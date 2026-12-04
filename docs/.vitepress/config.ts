import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitepress";

const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
  readonly version: string;
  readonly description: string;
};
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const dirty =
  execFileSync("git", ["status", "--porcelain"], {
    encoding: "utf8",
  }).trim() !== "";
const repository = "https://github.com/viell-dev/slop-effect-schema-http";

export default defineConfig({
  title: "Effect Schema HTTP",
  description: manifest.description,
  lang: "en-US",
  base: "/slop-effect-schema-http/",
  ignoreDeadLinks: false,
  head: [
    [
      "meta",
      {
        name: "documentation-commit",
        content: `${commit}${dirty ? "-dirty" : ""}`,
      },
    ],
    ["meta", { name: "library-version", content: manifest.version }],
  ],
  themeConfig: {
    nav: [
      {
        text: "Guide",
        items: [
          { text: "Getting started", link: "/getting-started" },
          { text: "Describe and execute a request", link: "/usage" },
          { text: "Recipes", link: "/recipes" },
        ],
      },
      {
        text: "Modules",
        items: [
          { text: "Overview", link: "/api" },
          { text: "Request", link: "/modules/request" },
          { text: "Body", link: "/modules/body" },
          { text: "Response", link: "/modules/response" },
          { text: "Operation", link: "/modules/operation" },
          { text: "Policy", link: "/modules/policy" },
          { text: "Interaction", link: "/modules/interaction" },
          { text: "UrlEncoding", link: "/modules/url-encoding" },
          { text: "Transport", link: "/modules/transport" },
        ],
      },
      {
        text: "Details",
        items: [
          { text: "Schema-backed input", link: "/schema-input" },
          { text: "Schema-backed groups", link: "/schema-groups" },
          { text: "Limits and recovery", link: "/limits" },
          { text: "Design contract", link: "/design" },
        ],
      },
      { text: manifest.version, link: "/versions" },
    ],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Overview", link: "/" },
          { text: "Getting started", link: "/getting-started" },
          { text: "Describe and execute a request", link: "/usage" },
          { text: "Recipes", link: "/recipes" },
        ],
      },
      {
        text: "Modules",
        items: [
          { text: "Overview", link: "/api" },
          { text: "Request", link: "/modules/request" },
          { text: "Body", link: "/modules/body" },
          { text: "Response", link: "/modules/response" },
          { text: "Operation", link: "/modules/operation" },
          { text: "Policy", link: "/modules/policy" },
          { text: "Interaction", link: "/modules/interaction" },
          { text: "UrlEncoding", link: "/modules/url-encoding" },
          { text: "Transport", link: "/modules/transport" },
        ],
      },
      {
        text: "Details",
        items: [
          { text: "Schema-backed input", link: "/schema-input" },
          { text: "Schema-backed groups", link: "/schema-groups" },
          { text: "Limits and recovery", link: "/limits" },
          { text: "Design contract", link: "/design" },
        ],
      },
      {
        text: "Releases and project",
        items: [
          { text: "Versions", link: "/versions" },
          { text: "What's in 0.22", link: "/release-notes/0.22" },
          {
            text: "Release history",
            link: "/release-notes/",
            collapsed: true,
            items: [
              { text: "What's in 0.21", link: "/release-notes/0.21" },
              { text: "What's in 0.20", link: "/release-notes/0.20" },
              { text: "What's in 0.19", link: "/release-notes/0.19" },
              { text: "What's in 0.18", link: "/release-notes/0.18" },
              { text: "What's in 0.17", link: "/release-notes/0.17" },
              { text: "What's in 0.16", link: "/release-notes/0.16" },
              { text: "What's in 0.15", link: "/release-notes/0.15" },
              { text: "What's in 0.14", link: "/release-notes/0.14" },
              { text: "What's in 0.13", link: "/release-notes/0.13" },
              { text: "What's in 0.12", link: "/release-notes/0.12" },
              { text: "What's in 0.11", link: "/release-notes/0.11" },
              { text: "What's in 0.10", link: "/release-notes/0.10" },
              { text: "What's in 0.9", link: "/release-notes/0.9" },
              { text: "What's in 0.8", link: "/release-notes/0.8" },
              { text: "What's in 0.7", link: "/release-notes/0.7" },
              { text: "What's in 0.6", link: "/release-notes/0.6" },
              { text: "What's in 0.5", link: "/release-notes/0.5" },
              { text: "What's in 0.4", link: "/release-notes/0.4" },
              { text: "What's in 0.3", link: "/release-notes/0.3" },
              { text: "What's in 0.2", link: "/release-notes/0.2" },
              { text: "What's in 0.1", link: "/release-notes/0.1" },
            ],
          },
          { text: "Detailed changelog", link: "/changelog" },
          { text: "Development and source", link: "/development" },
        ],
      },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: repository }],
    editLink: { pattern: `${repository}/edit/main/docs/:path` },
    outline: [2, 3],
    footer: {
      message: `${manifest.version} · <a href="${repository}/blob/main/LICENSE">MIT license</a>`,
      copyright: "Agent-maintained. The code is not human-reviewed.",
    },
  },
});
