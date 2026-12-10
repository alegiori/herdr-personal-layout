// Hurbie Repos: the repos of a hurbie workspace in an area → package tree, with the workspace's
// git rules. One mod, four roles: the panel, the row menu, the dialogs and a file's diff tab (props.role).
import { View } from "gpui-kit";
import { props } from "herdr";
import { Panel } from "./panel.js";
import { Menu } from "./menu.js";
import { Dialog } from "./dialog.js";
import { Diff } from "./diff.js";

export default class HurbieRepos extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.part = role === "menu" ? new Menu() : role === "dialog" ? new Dialog() : role === "diff" ? new Diff() : new Panel();
    this.part.init(cx);
  }

  render(cx) { return this.part.render(cx); }
}
