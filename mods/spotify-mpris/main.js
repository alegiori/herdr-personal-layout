// Spotify for the status bar on Linux, read and driven over MPRIS (D-Bus) with busctl.
// The bar: a small pill with the track and the transport buttons. Hover it for the player card;
// the full player (mod.open, or "+ Pin" in the card) is where playlists are pinned.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, HoverCard, Input, InputState } from "gpui-base";
import { exec, run, theme, appHome, props, layout, closeOverlay, openOverlay, readTextFile, writeTextFile, window as appWindow, checking } from "herdr";
import { getAllArgs, callArgs, volumeArgs, seekArgs, parseAll, clock, coverName } from "./mpris.js";
import { readPins, pinPlaylist } from "./pins.js";

const POLL_MS = 3000;
const TIMEOUT_MS = 3000;
const BLOCK_W = 250; // the bar block's width until its content is measured
const TITLE_MAX_W = 170; // the track title truncates past this
const BAR_PAD_W = 8; // the bar's left and right padding
const CARD_W = 380;
const CARD_H = 430;
const COVER = 82;
const GREEN = "#1ed760";
const HEAD_BG = "#18211d";
const TOP_BG = "#22443a";
const CONTROLS_BG = "#1b2923";
const BODY_BG = "#2a2b2e";
const PROGRESS = "#cfe3d9";
const DATA_DIR = "data/spotify-mpris"; // under the app home, which image() reads from
const PINS_FILE = () => `${appHome()}/${DATA_DIR}/pins.json`;
const SEARCH_URL = "https://open.spotify.com/search";
const LIBRARY_URL = "https://open.spotify.com/collection/playlists";
const icon = (name, size = 14) => svg(`mods/spotify-mpris/${name}.svg`).size(size);

// A layout node by id, anywhere in the tree.
function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}

export default class SpotifyMpris extends View {
  init(_props, cx) {
    this.player = null; // {status, track, position, volume}; null when Spotify isn't running
    this.readAt = 0;
    this.cover = null;
    this.hovered = false;
    this.pins = [];
    this.pinsRaw = null;
    this.pinForm = false;
    this.pinError = "";
    this.pinName = InputState.new({ placeholder: "Playlist name" });
    this.pinLink = InputState.new({ placeholder: "Spotify playlist link" });
    if (checking()) return;
    this.loadPins(cx);
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => {
      if (appWindow()?.visible === false) return;
      this.refresh(cx);
    });
    // The progress line moves between reads while a card is open.
    cx.timer.every(1000, (cx) => {
      if ((this.hovered || props()?.overlay) && this.player?.status === "Playing") cx.notify();
    });
  }

  // ---- reading ----

  refresh(cx) {
    cx.spawn(async (cx) => {
      const result = await exec("busctl", getAllArgs(), { timeout: TIMEOUT_MS }).catch(() => null);
      const next = result?.code === 0 ? parseAll(result.stdout) : null;
      const before = this.player;
      this.player = next;
      this.readAt = Date.now();
      this.showBlock();
      if (next?.track?.artUrl) this.fetchCover(next.track.artUrl, cx);
      const same = before && next && before.status === next.status && before.volume === next.volume
        && before.track?.id === next.track?.id && before.track?.title === next.track?.title;
      if (!same || this.hovered || props()?.overlay) cx.notify();
    });
  }

  // With `block` in the props (its layout block's id), the block stays shown, also while Spotify is closed,
  // and is as wide as its content. Earlier versions hid it or left it at 0 px: undo that once.
  showBlock() {
    const block = props()?.block;
    if (!block || props()?.overlay || this.blockShown) return;
    this.blockShown = true;
    const node = findNode(layout(), block);
    if (node?.hidden) run("layout.show", { id: block });
    this.resizeBlock(this.fitWidth ?? BLOCK_W);
  }

  // The bar's content was measured: fit the block to it.
  fitBlock(contentWidth) {
    this.fitWidth = Math.ceil(contentWidth) + BAR_PAD_W;
    if (this.blockShown) this.resizeBlock(this.fitWidth);
  }

  resizeBlock(px) {
    const block = props()?.block;
    if (!block || this.blockPx === px) return;
    this.blockPx = px;
    run("layout.resize", { id: block, px });
  }

  // The cover goes under the app home: image() only reads from there. A new name per cover, since
  // Herdr keeps what it loaded under a name.
  fetchCover(url, cx) {
    const name = coverName(url);
    if (!name || this.cover?.name === name || this.coverLoading === name) return;
    this.coverLoading = name;
    cx.spawn(async (cx) => {
      const file = `${DATA_DIR}/${name}.jpg`;
      const dir = `${appHome()}/${DATA_DIR}`;
      await exec("mkdir", ["-p", dir], { timeout: TIMEOUT_MS }).catch(() => null);
      const got = await exec("curl", ["-fsSL", "--max-time", "10", "-o", `${appHome()}/${file}`, url], { timeout: 15000 }).catch(() => null);
      this.coverLoading = null;
      if (got?.code === 0) {
        this.cover = { name, file };
        await exec("find", [dir, "-type", "f", "-name", "*.jpg", "!", "-name", `${name}.jpg`, "-delete"], { timeout: TIMEOUT_MS }).catch(() => null);
        cx.notify();
      }
    });
  }

  // ---- doing ----

  send(method, cx) {
    cx.spawn(async (cx) => {
      await exec("busctl", callArgs(method), { timeout: TIMEOUT_MS }).catch(() => null);
      this.refresh(cx);
    });
  }

  setVolume(volume, cx) {
    const next = Math.min(1, Math.max(0, Math.round(volume * 100) / 100));
    if (this.player) this.player.volume = next;
    cx.spawn(async (cx) => {
      await exec("busctl", volumeArgs(next), { timeout: TIMEOUT_MS }).catch(() => null);
      this.refresh(cx);
    });
    cx.notify();
  }

  // Jump to a place on the track: fraction 0..1 of its length.
  seek(fraction, cx) {
    const track = this.player?.track;
    if (!track?.id || !track.length) return;
    const micros = Math.min(1, Math.max(0, fraction)) * track.length;
    this.player.position = micros;
    this.readAt = Date.now();
    cx.spawn(async (cx) => {
      await exec("busctl", seekArgs(track.id, micros), { timeout: TIMEOUT_MS }).catch(() => null);
      this.refresh(cx);
    });
    cx.notify();
  }

  open(url) {
    exec("xdg-open", [url], { timeout: TIMEOUT_MS }).catch(() => null);
  }

  openPlayer() {
    openOverlay({ mod: "spotify-mpris", kind: "dialog", frame: "none", width: CARD_W, height: CARD_H });
  }

  // ---- pinned playlists ----

  loadPins(cx) {
    cx.spawn(async (cx) => {
      try {
        this.pinsRaw = (await readTextFile(PINS_FILE()).catch(() => null)) ?? null;
        this.pins = readPins(this.pinsRaw);
        this.pinError = "";
      } catch (e) {
        this.pinError = e.message;
      }
      cx.notify();
    });
  }

  savePins(next, cx) {
    cx.spawn(async (cx) => {
      try {
        await exec("mkdir", ["-p", `${appHome()}/${DATA_DIR}`], { timeout: TIMEOUT_MS }).catch(() => null);
        const text = `${JSON.stringify(next, null, 2)}\n`;
        await writeTextFile(PINS_FILE(), text, this.pinsRaw);
        this.pinsRaw = text;
        this.pins = next;
        this.pinError = "";
      } catch (e) {
        this.pinError = e.message;
      }
      cx.notify();
    });
  }

  addPin(cx) {
    try {
      const next = pinPlaylist(this.pins, this.pinName.value(), this.pinLink.value());
      this.pinName.set_value?.("");
      this.pinLink.set_value?.("");
      this.pinForm = false;
      this.savePins(next, cx);
    } catch (e) {
      this.pinError = e.message;
      cx.notify();
    }
  }

  // ---- pieces ----

  position() {
    const p = this.player;
    if (!p) return 0;
    const elapsed = p.status === "Playing" ? (Date.now() - this.readAt) * 1000 : 0;
    return Math.min(p.track?.length || Infinity, p.position + elapsed);
  }

  button(id, name, method, tooltip, size = 22) {
    const t = theme();
    return div().id(id).size(size).flex_none().rounded(5).flex().items_center().justify_center()
      .text_color(t.muted).cursor_pointer().hover((el) => el.bg(t.hover).text_color(t.foreground))
      .tooltip(tooltip).on_click((_e, cx) => this.send(method, cx)).child(icon(name));
  }

  // Three bars, moving while it plays.
  equalizer(playing, height = 12) {
    const bar = (period, from) => {
      const el = div().w(2).rounded(1).flex_none();
      return playing
        ? el.h(height).bg(GREEN).loop("height", { from, to: height, period, easing: "ease-in-out" })
        : el.h(Math.round(height / 3)).bg(theme().dim);
    };
    return h_flex().h(height).gap(2).items_end().flex_none()
      .child(bar(620, 3)).child(bar(840, 4)).child(bar(710, 2));
  }

  link(id, label, url) {
    const t = theme();
    return div().id(id).text_size(12.5).text_color("#ffffffe6").cursor_pointer()
      .hover((el) => el.text_color("#ffffff")).on_click(() => this.open(url)).child(`${label} ↗`);
  }

  // A click on the slider sets it to where the pointer is.
  slider(id, fill, knob, track, color, onSet) {
    const pct = Math.round(Math.min(1, Math.max(0, fill)) * 100);
    return h_flex().id(id).flex_1().h(14).items_center().min_w(0).cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        const width = e?.bounds?.width;
        if (e?.local_position && width > 0) onSet(e.local_position.x / width, cx);
      })
      .child(div().h(3).rounded(2).bg(color).w(`${pct}%`))
      .when(knob, (el) => el.child(div().size(10).rounded(5).flex_none().bg("#ffffff")))
      .child(div().h(3).rounded(2).bg(track).flex_1());
  }

  pinRow(pin, full, index = 0) {
    const t = theme();
    const tile = ["#5a4a7c", "#3f5b74", "#4c6b55", "#7a5a4a"][index % 4];
    return h_flex().id(`spotify-pin-${pin.id}`).h(44).px(4).gap(12).items_center().rounded(6).cursor_pointer()
      .hover((el) => el.bg("#ffffff10"))
      .on_click(() => this.open(`spotify:playlist:${pin.id}`))
      .tooltip("Open in Spotify")
      .child(div().size(34).rounded(6).flex_none().flex().items_center().justify_center().bg(tile).text_color("#ffffff").child(icon("playlist", 16)))
      .child(div().flex_1().min_w(0).truncate().text_size(14).text_color("#f2f2f2").child(pin.name))
      .when(full, (el) => el.child(
        div().id(`spotify-unpin-${pin.id}`).px(6).text_color(t.dim).cursor_pointer().tooltip("Unpin")
          .hover((x) => x.text_color(t.foreground))
          .on_click((e, cx) => { e?.stop_propagation?.(); this.savePins(this.pins.filter((p) => p.id !== pin.id), cx); })
          .child("−")));
  }

  pinForm_(t) {
    const field = (id, state) => Input.new(state).id(id).w_full().h(28).px(8).rounded(6).border_1().border_color(t.border).bg(t.input).text_size(12).text_color(t.foreground);
    const btn = (id, label, primary, onClick) => div().id(id).h(26).px(12).rounded(6).flex().items_center().text_size(11.5).font_semibold().cursor_pointer()
      .bg(primary ? GREEN : "#ffffff14").text_color(primary ? "#0b1a10" : t.foreground).hover((el) => el.opacity(0.85))
      .on_click((_e, cx) => onClick(cx)).child(label);
    return v_flex().gap(6).px(4).pb(6)
      .child(field("spotify-pin-name", this.pinName))
      .child(field("spotify-pin-link", this.pinLink))
      .child(h_flex().gap(6).justify_end()
        .child(btn("spotify-pin-cancel", "Cancel", false, (cx) => { this.pinForm = false; this.pinError = ""; cx.notify(); }))
        .child(btn("spotify-pin-save", "Pin", true, (cx) => this.addPin(cx))));
  }

  // ---- the card ----

  card(full) {
    const t = theme();
    const p = this.player;
    const track = p?.track;
    const playing = p?.status === "Playing";
    const length = track?.length ?? 0;
    const progress = length > 0 ? this.position() / length : 0;
    const volume = Number.isFinite(p?.volume) ? p.volume : 1;
    const art = this.cover
      ? image(this.cover.file).size(COVER).rounded(2).flex_none()
      : div().size(COVER).rounded(2).flex_none().bg("#ffffff18");
    const text = (value, color, size, bold) => div().min_w(0).truncate().text_size(size).text_color(color)
      .when(bold, (el) => el.font_semibold()).child(value);
    const header = h_flex().h(52).px(20).gap(8).items_center().bg(HEAD_BG)
      .child(div().flex_none().w(78).h(22).child(svg("mods/spotify-mpris/spotify-logo.svg").w(78).h(22).text_color("#ffffff")))
      .child(div().flex_1())
      .child(this.equalizer(playing, 9))
      .child(div().text_size(12).text_color("#ffffffb3").child(!p ? "Spotify closed" : playing ? "Now playing" : "Paused"))
      .when(Boolean(props()?.overlay), (el) => el.child(
        div().id("spotify-close").size(22).rounded(4).flex().items_center().justify_center().text_color("#ffffffcc").cursor_pointer()
          .hover((x) => x.bg("#ffffff18")).on_click(() => closeOverlay(props().overlay)).child("×")));

    const top = v_flex().px(20).pt(14).pb(12).gap(10).bg(TOP_BG)
      .child(h_flex().gap(20).items_center()
        .child(art)
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(text(track?.title ?? "Nothing playing", "#ffffff", 22, false))
          .child(text(track?.artist ?? "", "#ffffffe6", 14.5, false))
          .child(text(track?.album ?? "", "#ffffff99", 11.5, false))))
      .child(h_flex().gap(10).items_center().text_size(11).text_color("#ffffffcc")
        .child(div().w(32).child(clock(this.position())))
        .child(this.slider("spotify-progress", progress, false, "#ffffff2e", PROGRESS, (f, cx) => this.seek(f, cx)))
        .child(div().w(32).text_right().child(clock(length))));

    const controls = h_flex().px(20).py(12).gap(10).items_center().bg(CONTROLS_BG)
      .child(this.button("spotify-card-prev", "previous", "Previous", "Previous", 34))
      .child(div().id("spotify-card-play").size(52).rounded(26).flex_none().flex().items_center().justify_center().bg(GREEN)
        .text_color("#0b1a10").cursor_pointer().hover((el) => el.opacity(0.9)).tooltip(playing ? "Pause" : "Play")
        .on_click((_e, cx) => this.send("PlayPause", cx)).child(icon(playing ? "pause" : "play", 20)))
      .child(this.button("spotify-card-next", "next", "Next", "Next", 34))
      .child(div().flex_1())
      .child(div().text_size(12.5).text_color("#ffffffd9").child("Volume"))
      .child(div().w(120).flex().child(this.slider("spotify-volume", volume, true, "#ffffff2e", GREEN, (f, cx) => this.setVolume(f, cx))))
      .child(div().w(34).text_right().text_size(12).text_color("#ffffffd9").child(`${Math.round(volume * 100)}%`));

    const pinned = v_flex().id("spotify-pinned").px(20).pt(16).pb(8).gap(4).flex_1().min_h(0).overflow_y_scrollbar().bg(BODY_BG)
      .child(h_flex().items_center().pb(6)
        .child(div().flex_1().text_size(14.5).text_color("#ffffff").child("Pinned playlists"))
        .child(div().id("spotify-add-pin").text_size(12).text_color("#ffffffb3").cursor_pointer().hover((el) => el.text_color("#ffffff"))
          .on_click((_e, cx) => { if (full) { this.pinForm = !this.pinForm; this.pinError = ""; cx.notify(); } else this.openPlayer(); })
          .child("+ Pin")))
      .when(full && this.pinForm, (el) => el.child(this.pinForm_(t)))
      .when(Boolean(this.pinError), (el) => el.child(div().px(4).text_size(11).text_color(t.blocked).child(this.pinError)))
      .when(this.pins.length === 0 && !this.pinForm, (el) => el.child(div().px(4).py(6).text_size(12).text_color("#ffffff80").child("No pinned playlists yet.")))
      .children(this.pins.map((pin, i) => this.pinRow(pin, full, i)));

    const footer = h_flex().px(20).h(44).items_center().bg(BODY_BG).border_t(1).border_color("#ffffff1a")
      .child(this.link("spotify-search", "Spotify Search", SEARCH_URL))
      .child(div().flex_1())
      .child(this.link("spotify-library", "My Playlists", LIBRARY_URL));

    return v_flex().id("spotify-card").w(CARD_W).when(full, (el) => el.h(CARD_H)).rounded(10).border(1).border_color("#ffffff22")
      .overflow_hidden().shadow_lg().text_color(t.foreground).text_size(12)
      .on_hover((on) => { if (!full) this.hovered = on || this.hovered; })
      .child(header).child(top).child(controls).child(pinned).child(footer);
  }

  // ---- the bar ----

  trigger() {
    const t = theme();
    const running = this.player !== null;
    const playing = this.player?.status === "Playing";
    const track = this.player?.track;
    const label = !running ? "Spotify · not running"
      : track ? `${track.title}${track.artist ? ` · ${track.artist}` : ""}` : "Spotify";
    return h_flex().id("spotify-trigger").gap(6).items_center().flex_none().h(24).px(8).rounded(7).hover((el) => el.bg("#1b1d20"))
      .on_hover((on) => { this.hovered = on; })
      .on_size_change((size) => this.fitBlock(size.width))
      .when(running, (el) => el.child(this.equalizer(playing, 11)))
      .child(div().id("spotify-title").max_w(TITLE_MAX_W).min_w(0).truncate().when(!running, (el) => el.text_center()).text_color(playing ? t.foreground : t.dim).child(label))
      .when(running, (el) => el
        .child(this.button("spotify-prev", "previous", "Previous", "Previous"))
        .child(this.button("spotify-play", playing ? "pause" : "play", "PlayPause", playing ? "Pause" : "Play"))
        .child(this.button("spotify-next", "next", "Next", "Next")));
  }

  render() {
    // Opened with mod.open: the full player.
    if (props()?.overlay) return this.card(true);
    const t = theme();
    const bar = h_flex().size_full().pl(4).pr(4).items_center().justify_start().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8);
    if (this.player === null) return bar.child(this.trigger());
    return bar.child(
      HoverCard.new("spotify-card-hover").anchor("bottom_right").open_delay(150).close_delay(250)
        .trigger(this.trigger())
        .content(this.card(false)),
    );
  }
}
