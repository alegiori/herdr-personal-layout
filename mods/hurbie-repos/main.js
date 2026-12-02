// Hurbie Repos: the repos of a hurbie workspace in an area → package tree, with the workspace's
// git rules. One mod, three roles: the panel, the row menu and the dialogs (props.role).
import { View } from "gpui-kit";
import { props } from "herdr";
import { Panel } from "./panel.js";
import { Menu } from "./menu.js";
import { Dialog } from "./dialog.js";

export default class HurbieRepos extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.part = role === "menu" ? new Menu() : role === "dialog" ? new Dialog() : new Panel();
    this.part.init(cx);
  }

  render(cx) { return this.part.render(cx); }
}
