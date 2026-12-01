import { PALETTE_KEY, Radius, Space, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { tap } from '../platform/Haptics';

// The pieces every page is built of, as the Android app's components/ui.tsx and the desktop's
// DESIGN.md have them: content first, rows grouped in one rounded card with hairlines that start
// where the text does, one accent kept for what the user acts on, colour for state with a word or a
// mark beside it.

// The text sizes, two plus titles, as the Android app's type.
export class TypeSize {
  static readonly largeTitle: number = 28;
  static readonly title: number = 17;
  static readonly body: number = 16;
  static readonly rowTitle: number = 16;
  static readonly secondary: number = 14;
  static readonly caption: number = 13;
  static readonly micro: number = 12;
}

// The agents whose marks ship as the app's media (resources/base/media/agent_<id>.svg). TRAE's is
// Simple Icons 16.39.0's, as the desktop's (the drawing is CC0; the logo is ByteDance's trademark).
const MARKED: string[] = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'dsh', 'antigravity', 'zcode', 'kimi', 'gemini', 'codebuddy', 'codearts', 'trae'];
// Marks drawn in their own colours rather than the text's.
const COLOURED: string[] = ['dsh', 'antigravity', 'gemini', 'codebuddy', 'codearts'];

export function agentMark(agent: string): Resource {
  if (agent === 'claude') return $r('app.media.agent_claude');
  if (agent === 'codex') return $r('app.media.agent_codex');
  if (agent === 'cursor') return $r('app.media.agent_cursor');
  if (agent === 'opencode') return $r('app.media.agent_opencode');
  if (agent === 'pi') return $r('app.media.agent_pi');
  if (agent === 'dsh') return $r('app.media.agent_dsh');
  if (agent === 'antigravity') return $r('app.media.agent_antigravity');
  if (agent === 'zcode') return $r('app.media.agent_zcode');
  if (agent === 'kimi') return $r('app.media.agent_kimi');
  if (agent === 'gemini') return $r('app.media.agent_gemini');
  if (agent === 'codebuddy') return $r('app.media.agent_codebuddy');
  if (agent === 'trae') return $r('app.media.agent_trae');
  return $r('app.media.agent_codearts');
}

export function hasAgentMark(agent: string): boolean {
  return MARKED.indexOf(agent) >= 0;
}

export function colouredMark(agent: string): boolean {
  return COLOURED.indexOf(agent) >= 0;
}

// An agent's mark on a soft disc, with a corner dot for what it is doing: waiting, running, failed
// or nothing ('').
@Component
export struct AgentAvatar {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop agent: string = '';
  @Prop side: number = 40;
  @Prop status: string = '';

  private dot(): string {
    if (this.status === 'waiting') return this.colors.waiting;
    if (this.status === 'running') return this.colors.running;
    if (this.status === 'failed') return this.colors.danger;
    return '';
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Column() {
        if (hasAgentMark(this.agent)) {
          Image(agentMark(this.agent))
            .width(this.side * 0.5)
            .height(this.side * 0.5)
            .objectFit(ImageFit.Contain)
            .fillColor(colouredMark(this.agent) ? undefined : this.colors.text)
            .draggable(false)
        } else {
          Text(this.agent.slice(0, 1).toUpperCase())
            .fontSize(this.side * 0.4)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.textMuted)
        }
      }
      .width(this.side)
      .height(this.side)
      .borderRadius(this.side / 2)
      .backgroundColor(this.colors.raised)
      .justifyContent(FlexAlign.Center)
      if (this.dot().length > 0) {
        Column()
          .width(13)
          .height(13)
          .borderRadius(6.5)
          .backgroundColor(this.dot())
          .border({ width: 2.5, color: this.colors.surface })
          .offset({ x: 1, y: 1 })
      }
    }
    .width(this.side)
    .height(this.side)
    .accessibilityLevel('no')
  }
}

// What a group of rows is called, small and muted, with an optional count.
@Component
export struct SectionLabel {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  @Prop count: number = -1;
  @Prop tone: string = '';

  build() {
    Row({ space: Space.sm }) {
      Text(this.title)
        .fontSize(TypeSize.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.tone === 'waiting' ? this.colors.waiting : this.colors.textMuted)
      if (this.count >= 0) {
        Text(`${this.count}`)
          .fontSize(TypeSize.caption)
          .fontColor(this.colors.text3)
      }
    }
    .width('100%')
    .padding({ left: Space.xs, right: Space.xs })
    .accessibilityGroup(true)
  }
}

// A state as a small pill: a dot and a word in the state's colour, on its soft tint.
@Component
export struct StatusPill {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop label: string = '';
  // waiting, running, success or neutral
  @Prop tone: string = 'neutral';

  private color(): string {
    if (this.tone === 'waiting') return this.colors.waiting;
    if (this.tone === 'running') return this.colors.running;
    if (this.tone === 'success') return this.colors.success;
    return this.colors.textMuted;
  }

  private tint(): string {
    if (this.tone === 'waiting') return this.colors.waitingSoft;
    if (this.tone === 'running') return this.colors.runningSoft;
    return this.colors.raised;
  }

  build() {
    Row({ space: 6 }) {
      Column()
        .width(6)
        .height(6)
        .borderRadius(3)
        .backgroundColor(this.color())
      Text(this.label)
        .fontSize(TypeSize.micro)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.color())
    }
    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
    .borderRadius(Radius.pill)
    .backgroundColor(this.tint())
    .accessibilityGroup(true)
  }
}

// A round button with a system symbol, for a page's title bar.
@Component
export struct IconButton {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.plus');
  label: string = '';
  // plain or accent
  @Prop tone: string = 'plain';
  onTap: () => void = () => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.icon)
        .fontSize(19)
        .fontColor([this.tone === 'accent' ? this.colors.accentText : this.colors.text])
    }
    .width(40)
    .height(40)
    .backgroundColor(this.tone === 'accent' ? this.colors.accent : this.colors.raised)
    .accessibilityText(this.label)
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}

// The page's one main action, floating at the bottom where a thumb reaches it.
@Component
export struct FloatingButton {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.plus');
  label: string = '';
  onTap: () => void = () => {};

  build() {
    Button() {
      Row({ space: Space.sm }) {
        SymbolGlyph(this.icon)
          .fontSize(18)
          .fontColor([this.colors.accentText])
        Text(this.label)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accentText)
      }
      .padding({ left: Space.xl, right: Space.xl })
    }
    .height(52)
    .borderRadius(Radius.pill)
    .backgroundColor(this.colors.accent)
    .shadow({ radius: 16, color: '#29000000', offsetY: 4 })
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}

// A row's leading icon: a system symbol on a soft square, in the row's tone (plain, accent,
// danger, waiting, running or success).
@Component
export struct RowIcon {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.gearshape');
  @Prop tone: string = 'plain';
  @Prop side: number = 40;

  private ink(): string {
    if (this.tone === 'accent') return this.colors.accent;
    if (this.tone === 'danger') return this.colors.danger;
    if (this.tone === 'waiting') return this.colors.waiting;
    if (this.tone === 'running') return this.colors.running;
    if (this.tone === 'success') return this.colors.success;
    if (this.tone === 'muted') return this.colors.textMuted;
    return this.colors.text;
  }

  private ground(): string {
    if (this.tone === 'accent') return this.colors.accentSoft;
    if (this.tone === 'danger') return this.colors.dangerSoft;
    if (this.tone === 'waiting') return this.colors.waitingSoft;
    if (this.tone === 'running') return this.colors.runningSoft;
    return this.colors.raised;
  }

  build() {
    Column() {
      SymbolGlyph(this.icon)
        .fontSize(this.side * 0.47)
        .fontColor([this.ink()])
    }
    .width(this.side)
    .height(this.side)
    .borderRadius(this.side >= 40 ? Radius.md : Radius.sm)
    .backgroundColor(this.ground())
    .justifyContent(FlexAlign.Center)
    .accessibilityLevel('no')
  }
}

// A page's large title and what is said under it, as the Android app's list screens open.
@Component
export struct LargeTitle {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  @Prop subtitle: string = '';

  build() {
    Column({ space: Space.xs }) {
      Text(this.title)
        .fontSize(TypeSize.largeTitle)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.subtitle.length > 0) {
        Text(this.subtitle)
          .fontSize(TypeSize.secondary)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.xs, bottom: Space.sm })
  }
}

// A small centred block for a page with nothing to list: a symbol on a soft disc, a title, a line.
@Component
export struct EmptyState {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.ellipsis_message');
  @Prop title: string = '';
  @Prop body: string = '';

  build() {
    Column({ space: Space.md }) {
      Column() {
        SymbolGlyph(this.icon)
          .fontSize(28)
          .fontColor([this.colors.accent])
      }
      .width(64)
      .height(64)
      .borderRadius(32)
      .backgroundColor(this.colors.accentSoft)
      .justifyContent(FlexAlign.Center)
      .margin({ bottom: Space.xs })
      Text(this.title)
        .fontSize(TypeSize.title)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.text)
        .textAlign(TextAlign.Center)
      if (this.body.length > 0) {
        Text(this.body)
          .fontSize(TypeSize.secondary)
          .lineHeight(20)
          .fontColor(this.colors.textMuted)
          .textAlign(TextAlign.Center)
      }
    }
    .width('100%')
    .padding({ top: 48, bottom: 48, left: Space.xxl, right: Space.xxl })
  }
}
