// Spotify over MPRIS (D-Bus) with busctl: no extra package, Linux only.
const DEST = "org.mpris.MediaPlayer2.spotify";
const PATH = "/org/mpris/MediaPlayer2";
const IFACE = "org.mpris.MediaPlayer2.Player";

// One call returns everything the bar and the card show.
export const getAllArgs = () => ["--user", "--json=short", "call", DEST, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "GetAll", "s", IFACE];
export const callArgs = (method) => ["--user", "call", DEST, PATH, IFACE, method];
export const seekArgs = (trackId, micros) => ["--user", "call", DEST, PATH, IFACE, "SetPosition", "ox", trackId, String(Math.round(micros))];
export const volumeArgs = (volume) => ["--user", "set-property", DEST, PATH, IFACE, "Volume", "d", String(volume)];

const parse = (stdout) => {
  try { return JSON.parse(stdout); } catch { return null; }
};

// {status, track, position (µs), volume (0..1)}, or null when it isn't an MPRIS answer.
export function parseAll(stdout) {
  const props = parse(stdout)?.data?.[0];
  if (!props || typeof props !== "object") return null;
  const status = props.PlaybackStatus?.data;
  if (typeof status !== "string") return null;
  const meta = props.Metadata?.data ?? {};
  const title = meta["xesam:title"]?.data;
  const artists = meta["xesam:artist"]?.data;
  const track = title ? {
    title,
    artist: Array.isArray(artists) ? artists.join(", ") : "",
    album: meta["xesam:album"]?.data ?? "",
    artUrl: meta["mpris:artUrl"]?.data ?? "",
    length: Number(meta["mpris:length"]?.data) || 0,
    id: meta["mpris:trackid"]?.data ?? "",
  } : null;
  return { status, track, position: Number(props.Position?.data) || 0, volume: Number(props.Volume?.data) };
}

// 158237000 µs -> "2:38".
export function clock(micros) {
  const total = Math.max(0, Math.floor((Number(micros) || 0) / 1e6));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// A file name for a cover: the last part of its address, letters and digits only.
export function coverName(url) {
  const last = String(url).split("/").pop() ?? "";
  return last.replace(/[^A-Za-z0-9]/g, "").slice(0, 64);
}
