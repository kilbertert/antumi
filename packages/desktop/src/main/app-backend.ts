import type { SpawnOptions } from 'node:child_process'
import { join } from 'node:path'
import { compareVersions, type CoreEndpoint } from '@antumi/protocol'
import { antumiPaths, readCoreEndpoint } from '@antumi/protocol/node'
import type { BackendAccess, BackendLocation, BackendLocationState, BackendProblem, SaveBackendServer, SavedSshServer, SshStartupProgress, SshStartupStage } from '../shared/backend-location'
import { ensureBackend, replaceOldDaemon, restoreCore, stopBackendForInstall, type BackendStop } from './backend'
import { readBackendLocation, writeBackendLocation } from './backend-location'
import { readSavedServers, SAVED_SERVER_LIMIT, writeSavedServers } from './backend-servers'
import { backendAccess, type BackendElsewhere, type BackendFiles } from './linux-backend/backend-elsewhere'
import { bundledLinuxBackend, type LinuxArch } from './linux-backend/bundled-archive'
import type { LinuxBackendArchive } from './linux-backend/linux-backend'
import { fetchNodeInto } from './linux-backend/managed-node'
import { readRemoteConfig, RemoteSession } from './remote-core'
import { nodeSshHost, sshExecutable } from './ssh/ssh-command'
import { SshSession } from './ssh/ssh-session'
import { listDistros } from './wsl/wsl-distros'
import { WslSession } from './wsl/wsl-session'
import { WatchedSsh, type WatchedBackend } from './watched-backends'

// The backend this app talks to, wherever the user chose to run it: on this machine as ever, in a
// WSL distro (docs/WSL.md), on a server over SSH (docs/REMOTE.md), or on a remote host over ssh
// from remote.json (docs/REMOTE-CORE.md). A WSL or SSH backend that will not start falls back to
// this machine's; a remote.json backend that will not is a problem to show, never a cue to run
// this machine's — the user's work belongs on the machine they named. The rest of main asks here
// what the backend can do (BackendElsewhere), never which kind it is.

export type AppBackendOptions = {
  // The user's choice, beside the app's other preferences.
  locationFile: string
  // The servers kept for the location picker, beside the choice.
  serversFile: string
  // The browser host's file when core is not on this machine to read the usual one.
  privateHostFile: string
  version: string
  packaged: boolean
  platform: NodeJS.Platform
  resources: string
  // Where the Linux archives are in a build that does not carry them: one made from source, pointed
  // at pack-linux-backend's output to try a remote backend.
  linuxBackendFolder?: string
  // An ssh config in place of ~/.ssh/config, from source only: to reach a throwaway server.
  sshConfig?: string
  // Where Node archives fetched for a machine that cannot download them itself are kept.
  nodeCache: string
  onSshStartup?: (progress: SshStartupProgress) => void
}


const RESTORE_CHECK_MS = 5_000

export class AppBackend {
  private chosen: BackendLocation = { kind: 'local' }
  private servers: SavedSshServer[] = []
  private serversLoaded = false
  private session: BackendElsewhere | null = null
  private problem: BackendProblem | null = null
  private decided: Promise<void> | null = null
  private started: Promise<void> | null = null
  private restoring: Promise<void> | null = null
  private restoreChecked = 0
  private sshProgress: SshStartupProgress | null = null

  constructor(private readonly options: AppBackendOptions) {}

  // The archive a Linux machine of this architecture takes, where the installer put it; null in a
  // build without it.
  private linuxArchive(arch: LinuxArch): Promise<LinuxBackendArchive | null> {
    if (this.options.packaged) return bundledLinuxBackend(this.options.resources, arch)
    const folder = this.options.linuxBackendFolder
    return folder ? bundledLinuxBackend(folder, arch, '') : Promise.resolve(null)
  }

  // The archive a WSL distro takes; null off Windows or in a build without it.
  private archive(): Promise<LinuxBackendArchive | null> {
    return this.options.platform === 'win32' ? this.linuxArchive('x64') : Promise.resolve(null)
  }

  private async sshSupported(): Promise<boolean> {
    if (!sshExecutable(nodeSshHost(null))) return false
    return (await this.linuxArchive('x64')) !== null || (await this.linuxArchive('arm64')) !== null
  }

  // Starts the backend where the user chose, once. One in WSL that will not start leaves the app
  // on this machine's, and `state` saying why. One remote never reaches that fallback: silently
  // serving this machine's core is the failure remote mode exists to prevent.
  start(): Promise<void> {
    this.started ??= this.decide().then(() => {
      if (this.session || this.chosen.kind === 'remote') return undefined
      return ensureBackend()
    })
    return this.started
  }

  // Which backend this is: the one in WSL once it runs, the remote one once its link is up, else
  // this machine's.
  private decide(): Promise<void> {
    this.decided ??= (async () => {
      await this.loadServers()
      this.chosen = await readBackendLocation(this.options.locationFile)
      const chosen = this.chosen
      let session: BackendElsewhere
      if (chosen.kind === 'remote') {
        const remote = readRemoteConfig()
        if (remote.kind !== 'on') {
          // Half-configured is an error to show, not "off": remote was chosen.
          this.problem = { kind: 'remote-config', detail: remote.kind === 'broken' ? remote.problem : 'remote.json is missing or unreadable' }
          console.error(`[antumi] remote is chosen but remote.json is not usable: ${this.problem.detail}`)
          return
        }
        session = new RemoteSession(remote.config)
      } else if (chosen.kind === 'wsl') {
        const archive = await this.archive()
        if (!archive) return
        session = new WslSession({ distro: chosen.distro, version: this.options.version, archive, fetchNode: fetchNodeInto(this.options.nodeCache) })
      } else if (chosen.kind === 'ssh') {
        const real = nodeSshHost(join(antumiPaths().home, 'ssh'))
        const config = this.options.packaged ? undefined : this.options.sshConfig
        const host = config ? { ...real, spawn: (file: string, args: string[], spawnOptions: SpawnOptions) => real.spawn(file, ['-F', config, ...args], spawnOptions) } : real
        session = new SshSession({
          destination: chosen.host,
          version: this.options.version,
          archive: (arch) => this.linuxArchive(arch),
          host,
          fetchNode: fetchNodeInto(this.options.nodeCache),
          allowSharedStorage: chosen.allowSharedStorage === true,
          report: (stage) => this.reportSshStage(chosen.host, stage),
          reportProblem: (problem) => {
            if (this.sshProgress) this.publishSshStartup({
              ...this.sshProgress,
              failure: { problem, at: Date.now(), fellBack: this.session === null }
            })
          },
          reportTunnelError: (detail) => {
            const progress = this.sshProgress
            const stage = progress?.steps.at(-1)?.stage
            if (progress && (stage === 'tunnel' || stage === 'connect') && detail !== progress.tunnelError) {
              this.publishSshStartup({ ...progress, tunnelError: detail })
            }
          }
        })
      } else {
        return
      }
      this.problem = await session.start()
      if (!this.problem) {
        this.session = session
        return
      }
      console.error(`[antumi] the backend at ${JSON.stringify(chosen)} did not start: ${JSON.stringify(this.problem)}`)
      session.stop()
    })()
    return this.decided
  }

  // Available before decide() finishes, including to a renderer that opened midway through startup.
  sshStartup(): SshStartupProgress | null {
    return this.sshProgress
  }

  private reportSshStage(host: string, stage: SshStartupStage): void {
    const step = { stage, at: Date.now() }
    const current = this.sshProgress
    this.publishSshStartup({
      host,
      steps: stage === 'probe' || !current ? [step] : [...current.steps, step],
      failure: null,
      tunnelError: null
    })
  }

  private publishSshStartup(progress: SshStartupProgress): void {
    this.sshProgress = progress
    this.options.onSshStartup?.(progress)
  }

  // Re-read on every call: core rewrites its endpoint with a new port/token on restart. Nothing
  // until it is known which backend this is: the renderer must not find this machine's core while
  // the chosen one is still starting — and never when remote was chosen and did not come up.
  async coreEndpoint(): Promise<CoreEndpoint | null> {
    await this.decide()
    if (!this.session) {
      if (this.chosen.kind === 'remote') return null
      return readCoreEndpoint()
    }
    const endpoint = await this.session.endpoint()
    const progress = this.sshProgress
    if (endpoint && progress?.steps.at(-1)?.stage === 'tunnel') this.reportSshStage(progress.host, 'connect')
    return endpoint
  }

  // Asked while a window looks for core, which it does only without one: brings back this machine's
  // core if it went away after launch. Not before the launch's own start, and at most every few
  // seconds however many windows retry.
  restoreCore(): void {
    if (!this.started || this.restoring || Date.now() - this.restoreChecked < RESTORE_CHECK_MS) return
    this.restoring = this.started
      .then(() => (this.session || this.chosen.kind === 'remote' ? undefined : restoreCore()))
      .catch((error: unknown) => console.error('[antumi] core was not started again', error))
      .finally(() => {
        this.restoring = null
        this.restoreChecked = Date.now()
      })
  }

  async replaceOldDaemon(): Promise<void> {
    await this.decide()
    if (this.session) return this.session.replaceOldDaemon()
    if (this.chosen.kind === 'remote') return
    return replaceOldDaemon()
  }

  // Where the browser host says it listens. Core elsewhere is told through the tunnel instead, and
  // a core of this machine, left running from before, must not find the host as its own — least of
  // all when remote was chosen, where no local core should answer at all.
  browserHostFile(): string {
    return this.session || this.chosen.kind === 'remote' ? this.options.privateHostFile : antumiPaths().browserHostFile
  }

  browserHostStarted(host: { port: number; token: string }): void {
    this.session?.setBrowserHost(host)
  }

  // Where the backend runs, and whether this machine reaches its files, for the renderer.
  access(): BackendAccess {
    if (this.chosen.kind === 'remote') {
      return { where: this.session?.where ?? null, filesHere: false }
    }
    return backendAccess(this.session)
  }

  // Whether the remote.json host runs the backend: its files are core's, not this machine's to open.
  isRemote(): boolean {
    return this.chosen.kind === 'remote'
  }

  // Why a chosen remote is not up, for the banner that would otherwise just say "waiting for
  // core"; null once it is, and always for the other locations.
  remoteProblem(): string | null {
    const problem = this.problem
    return this.chosen.kind === 'remote' && problem && (problem.kind === 'remote-config' || problem.kind === 'remote-link') ? problem.detail : null
  }

  // What the installer needs stopped: this machine's daemon and core — or, when the backend is
  // remote, only the link to it, which is this app's own child. The far side is untouched either
  // way: replacing this app's files cannot disturb it.
  async stopForInstall(confirmed?: readonly string[]): Promise<BackendStop> {
    await this.decide()
    if (this.session instanceof RemoteSession) {
      this.session.stop()
      return { stopped: true }
    }
    if (this.chosen.kind === 'remote') return { stopped: true }
    return stopBackendForInstall(confirmed)
  }

  // A path chosen on this machine as core names it; null for one core cannot reach.
  toBackendPath(path: string): string | null {
    return this.session ? this.session.toBackendPath(path) : path
  }

  // A path core named as this machine opens it; null for one with no spelling here.
  fromBackendPath(path: string): string | null {
    return this.session ? this.session.fromBackendPath(path) : path
  }

  // Where a folder dialog opens when the renderer names no place; the system's own choice when
  // undefined.
  dialogStart(): string | undefined {
    return this.session?.dialogStart()
  }

  // The backend's files where this machine has no path to them, read and put through its way
  // there; null where it opens them by path (this machine, WSL).
  files(): BackendFiles | null {
    return this.session?.files() ?? null
  }

  // The proxy the built-in browser goes out through, so a page reaches what the backend's machine
  // does (a dev server on its localhost); null where it goes out from here.
  async browserProxy(): Promise<string | null> {
    await this.decide()
    const port = this.session ? await this.session.socksPort() : null
    return port === null ? null : `socks5://127.0.0.1:${port}`
  }

  async state(): Promise<BackendLocationState> {
    await this.decide()
    const wsl = (await this.archive()) !== null
    const listed = wsl ? await listDistros() : null
    const remote = readRemoteConfig()
    return {
      wsl,
      ssh: await this.sshSupported(),
      chosen: this.chosen,
      servers: this.servers,
      // A remote that would not come up still reads remote: nothing else is serving, and the
      // problem says so — unlike WSL/SSH there is no fallback to report.
      running: this.session ? this.session.where.kind : this.chosen.kind === 'remote' ? 'remote' : 'local',
      newerBackend: this.newerBackend(),
      distros: listed?.status === 'ok' ? listed.distros.map(({ name, version, isDefault }) => ({ name, version, isDefault })) : wsl ? null : [],
      remote: remote.kind === 'off' ? null : remote.kind === 'on' ? { host: remote.config.sshHost, error: null } : { host: null, error: remote.problem },
      problem: this.problem
    }
  }

  // The version of a backend newer than this app, which a server several apps reach keeps.
  private newerBackend(): string | null {
    const version = this.session?.coreVersion() ?? null
    return version && compareVersions(version, this.options.version) > 0 ? version : null
  }

  // Kept for the next start: the app talks to one backend for as long as it runs.
  async choose(location: BackendLocation): Promise<void> {
    await writeBackendLocation(this.options.locationFile, location)
    this.chosen = location
    if (location.kind === 'ssh') await this.rememberServer(location)
  }

  // A saved server keeps the consent it was last used with, so switching back needs no new prompt.
  private async rememberServer(location: Extract<BackendLocation, { kind: 'ssh' }>): Promise<void> {
    await this.loadServers()
    if (!this.servers.some((server) => server.host === location.host)) return
    this.servers = this.servers.map((server) => server.host === location.host
      ? {
          host: server.host,
          ...(server.name ? { name: server.name } : {}),
          ...(location.allowSharedStorage === true ? { allowSharedStorage: true } : {})
        }
      : server)
    await writeSavedServers(this.options.serversFile, this.servers)
  }

  private async loadServers(): Promise<void> {
    if (this.serversLoaded) return
    this.servers = await readSavedServers(this.options.serversFile)
    this.serversLoaded = true
  }

  // Keep or forget a server for the picker; this changes no running backend.
  async setServerSaved(request: SaveBackendServer): Promise<SavedSshServer[]> {
    await this.loadServers()
    const existing = this.servers.find((saved) => saved.host === request.host)
    // A name left out keeps the one it had; an empty one takes it away.
    const name = request.name === undefined ? existing?.name : request.name.trim() || undefined
    const allow = request.allowSharedStorage === undefined ? existing?.allowSharedStorage === true : request.allowSharedStorage === true
    const server: SavedSshServer = {
      host: request.host,
      ...(name ? { name } : {}),
      ...(allow ? { allowSharedStorage: true } : {})
    }
    this.servers = request.saved
      ? [server, ...this.servers.filter((saved) => saved.host !== request.host)].slice(0, SAVED_SERVER_LIMIT)
      : this.servers.filter((saved) => saved.host !== request.host)
    await writeSavedServers(this.options.serversFile, this.servers)
    return this.servers
  }

  // What the user calls a kept server, for notifications about it.
  serverName(host: string): string | undefined {
    return this.servers.find((server) => server.host === host)?.name
  }

  // Where this app actually talks to, after a chosen one that would not start fell back here.
  async runningLocation(): Promise<BackendLocation> {
    await this.decide()
    const where = this.session?.where
    if (!where) return this.chosen.kind === 'remote' ? { kind: 'remote' } : { kind: 'local' }
    if (where.kind === 'remote') return { kind: 'remote' }
    if (where.kind === 'wsl') return { kind: 'wsl', distro: where.distro }
    const consent = this.chosen.kind === 'ssh' && this.chosen.host === where.host
      ? this.chosen.allowSharedStorage === true
      : this.servers.find((server) => server.host === where.host)?.allowSharedStorage === true
    return { kind: 'ssh', host: where.host, ...(consent ? { allowSharedStorage: true } : {}) }
  }

  // A backend this app is not on, only to be watched: it is never installed or started here. Null
  // where there is nothing to watch yet, as inside WSL.
  watch(location: BackendLocation): WatchedBackend | null {
    if (location.kind === 'local') return { endpoint: () => readCoreEndpoint(), stop: () => {} }
    if (location.kind !== 'ssh') return null
    const real = nodeSshHost(join(antumiPaths().home, 'ssh'))
    const config = this.options.packaged ? undefined : this.options.sshConfig
    const host = config ? { ...real, spawn: (file: string, args: string[], spawnOptions: SpawnOptions) => real.spawn(file, ['-F', config, ...args], spawnOptions) } : real
    return new WatchedSsh({
      destination: location.host,
      version: this.options.version,
      archive: (arch) => this.linuxArchive(arch),
      host,
      fetchNode: fetchNodeInto(this.options.nodeCache),
      allowSharedStorage: location.allowSharedStorage === true
    })
  }

  // Lets go of the tunnel to a backend elsewhere; daemon and core run on wherever they are.
  stop(): void {
    this.session?.stop()
  }
}
