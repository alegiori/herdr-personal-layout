// The setup guide: making a personal Google OAuth client for this mod, from scratch. Each step
// has a button that opens its Google Cloud page; the last ones open the folder for the file.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, theme } from "herdr";
import { material } from "./look.js";

const CLIENT_FOLDER = ".config/herdr-todo";

const STEPS = [
  {
    title: "Create a Google Cloud project",
    text: "Sign in with the Google account whose tasks you want, and create a project. Any name works, for example \"Herdr Todo\". Keep it selected in the top bar for the next steps.",
    link: ["Open project creation", "https://console.cloud.google.com/projectcreate"],
  },
  {
    title: "Turn on the Google Tasks API",
    text: "On the Google Tasks API page, click Enable.",
    link: ["Open Tasks API", "https://console.cloud.google.com/apis/library/tasks.googleapis.com"],
  },
  {
    title: "Set up the consent screen",
    text: "In Google Auth Platform, click Get started. Give the app a name and your email, choose External as the audience, add your email as contact, and create it.",
    link: ["Open Google Auth Platform", "https://console.cloud.google.com/auth/overview"],
  },
  {
    title: "Add yourself as a test user",
    text: "In Audience, under Test users, click Add users and enter your Google address. Without it, Google blocks the sign-in with \"Error 403: access_denied\".",
    link: ["Open Audience", "https://console.cloud.google.com/auth/audience"],
  },
  {
    title: "Create a Desktop app client",
    text: "In Clients, click Create client, choose Desktop app as the type, create it, and click Download JSON.",
    link: ["Open Clients", "https://console.cloud.google.com/auth/clients"],
  },
  {
    title: "Save the file for the mod",
    text: `Move the downloaded file to ~/${CLIENT_FOLDER}/ and rename it client_secret.json. Keep it private: it identifies your app to Google.`,
    folder: true,
  },
  {
    title: "Sign in",
    text: "Click Check again below, then Sign in with Google. Google warns that it hasn't verified the app: it's your own app, so click Continue and allow access to Tasks.",
  },
  {
    title: "Optional: stay signed in",
    text: "While the app is in Testing, Google asks you to sign in again about every 7 days. In Audience, Publish app avoids that; you still skip Google's review, since only you use it.",
    link: ["Open Audience", "https://console.cloud.google.com/auth/audience"],
  },
];

export const guideMethods = {
  openLink(url) {
    exec("xdg-open", [url]).catch((e) => {
      this.error = `Cannot open the browser: ${e.message ?? e}`;
    });
  },

  // Made first if missing, so the file has somewhere to go.
  openClientFolder() {
    const folder = `${home()}/${CLIENT_FOLDER}`;
    exec("mkdir", ["-p", folder])
      .then(() => exec("xdg-open", [folder]))
      .catch((e) => {
        this.error = `Cannot open ${folder}: ${e.message ?? e}`;
      });
  },

  guideStep(step, index, t) {
    const m = material();
    return h_flex()
      .id(`todo-guide-${index}`)
      .flex_none()
      .items_start()
      .gap(14)
      .p(16)
      .rounded(16)
      .bg(t.raised)
      .child(
        div()
          .size(28)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(14)
          .bg(m.primary)
          .text_color(m.onPrimary)
          .text_size(13)
          .font_medium()
          .child(String(index + 1)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .child(div().pt(4).text_size(14).font_medium().child(step.title))
          .child(div().text_size(13).whitespace_normal().text_color(t.muted).child(step.text))
          .when(Boolean(step.link), (el) =>
            el.child(h_flex().mt(4).child(this.button(`todo-guide-link-${index}`, step.link[0], () => this.openLink(step.link[1])))),
          )
          .when(Boolean(step.folder), (el) =>
            el.child(h_flex().mt(4).child(this.button(`todo-guide-folder-${index}`, "Open the folder", () => this.openClientFolder()))),
          ),
      );
  },

  // The whole guide, ending with a check for the file.
  guideView(t) {
    return v_flex()
      .id("todo-guide")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .px(12)
      .pb(16)
      .gap(10)
      .child(
        v_flex()
          .px(8)
          .pt(4)
          .pb(4)
          .gap(6)
          .child(div().text_size(16).font_medium().child("Connect Google Tasks"))
          .child(
            div()
              .text_size(13)
              .whitespace_normal()
              .text_color(t.muted)
              .child("Google Tasks needs your own Google Cloud app to let this mod in. It's free and takes about 5 minutes, once."),
          ),
      )
      .children(STEPS.map((step, i) => this.guideStep(step, i, t)))
      .child(h_flex().pt(4).justify_end().child(this.button("todo-setup-check", "Check again", (cx) => {
        this.showGuide = false;
        this.load(cx);
      }, true)));
  },
};
