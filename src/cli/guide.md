# floorplan: how to write a plan

You write a plan as one HTML file; the user reads it in the planner, answers its decisions,
comments on any part of it, and sends feedback. You update the plan until they press **Build it**.

## The rule

A plan is not permission to build. Until `listen` prints a line starting with `BUILD`, change
only the plan file: no project code, no dependencies, no migrations, no commits. Answers,
approvals and "looks good" are not `BUILD`.

## The loop

1. Write `.floorplan/<name>.html` (`<name>`: letters, digits, `.`, `_`, `-`).
2. `floorplan open <name> --listen`: starts the planner, shows the plan to the user, then
   listens. Run it as a background task if your harness tells you when one finishes, otherwise
   in the foreground. It prints nothing more until the user sends, then prints what they sent
   and what to do next, and exits. (`floorplan listen <name>` listens alone.)
3. Do what it says. For `FEEDBACK`: edit the plan file, then
   `floorplan reply <name> "<what changed>" --listen`. The page reloads on its own, marks
   what changed since the last revision, and keeps the user's answers.
4. `ENDED`: stop. `BUILD`: build the plan as it stands, then `floorplan reply <name> "<what you built>"`.
   The user may end the plan while you build; then `reply` prints `ENDED` and posts nothing, and
   telling them in the chat is enough.
5. If no tab shows the plan any more, `reply` prints `NOT SEEN` and doesn't listen: tell the user
   in the chat instead.

If `listen` is killed, run it again: nothing sent is lost. One listen holds a plan: a new one takes
it over, and the older prints `STOPPED` and exits.

A message or comment marked `(dictated: may contain mishearings)` was spoken: read it for its
meaning, and ask when a word doesn't fit rather than building on it.

## Writing the plan

- Plain HTML, self-contained. Start from:

  ```html
  <!doctype html>
  <html lang="en">
  <head><meta charset="utf-8"><title>Short name</title>
  <link rel="stylesheet" href="planner.css"></head>
  <body><main> … </main></body>
  </html>
  ```

  `planner.css` is the planner's design system (in the planner it wears the user's theme) with
  plain element styles: `main`, `section`, headings, `table`, `pre`, `code`, and the classes
  `.card`, `.grid` (responsive columns), `.eyebrow`, `.muted`, `.tag`, `.note` (`.good`,
  `.risk`, `.bad`). Use its variables (`--bg`, `--surface`, `--surface-2`, `--text`, `--muted`,
  `--line`, `--accent`, `--add`, `--del`, `--risk`, `--space-1`…`--space-8`, `--radius-sm|md`) in
  your own `<style>`; no raw colors, so both themes work.

- Structure: the goal and what's true today, then the proposal (what changes, where), then
  risks. Make it complete enough that another developer could build it from the plan alone: the
  files that change, what fails and what the user sees then, existing data that must migrate, and
  what stays compatible. Put each decision where it's about: beside the part of the proposal it changes, or as the
  visuals themselves (below), not saved up for the end. Verify every claim about the code before writing it. Show, don't tell:
  inline SVG diagrams for flows and architecture, tables for comparisons, a mock in the
  product's own look for UI (below). Short sections with headings; no walls of prose.
- Give an SVG chart a `viewBox` about the width it's shown at, so its text reads at the page's size.
- Give sections an `id` or a heading: comments and the changed-since marks find blocks by them.
- No layout that scrolls sideways: `minmax(0, 1fr)` columns, `min-width: 0`, wrap long code.
- Everything stays in `main`'s 1152px column, text and wide content alike: a wide table, mock or
  diagram is laid out at the column's width. A plan that is mostly a mock of the whole app at its
  real width, or a big board: `<main class="full">`, the window's width. Not for one wide table.
- Scripts and styles may be inline or from cdn.jsdelivr.net, cdnjs.cloudflare.com or unpkg.com;
  fonts from Google Fonts. The plan can't fetch anything. Images, stylesheets and other files go
  in `.floorplan/<name>.assets/` and are referenced by relative path (`<name>.assets/logo.svg`):
  the planner serves plans, their `.assets/` folders and `planner.css`, nothing else.

## Mocks of the project's UI

<!-- mocks:live -->
Live mocks are on: every mock of the project's UI mounts its real components, so the user tries
the real thing (step 1 and "Interactive mocks" below). Static markup is only the fallback for UI
that can't run in a browser.

<!-- /mocks:live -->
A mock must look like the project, not like the planner. Put it in `<div class="app-mock">`:
`planner.css` styles nothing inside it. Then give it the project's real look, best first:

0. What the user asked for: a look, a reference or a design they named comes first.
<!-- mocks:fit -->
1. The project has components (React, Vue, …): render the real ones to static HTML (React's
   `renderToStaticMarkup`) with the project's built CSS, from a script you keep outside
   `.floorplan/`. Paste the HTML into the plan.
<!-- /mocks:fit -->
<!-- mocks:live -->
1. The project has components (React, Vue, …): bundle the real ones with fake data into
   `.floorplan/<name>.assets/mock.js` (the project's own bundler, from a script you keep outside
   `.floorplan/`), link the project's built CSS, and mount them in the plan.
<!-- /mocks:live -->
2. Otherwise: copy the project's stylesheet or its design tokens to `.floorplan/<name>.assets/`,
   link it, and write the mock with the project's own class names.
3. A project with no UI of its own yet: `planner.css`'s look, outside `.app-mock`.

Scope the copied CSS to the mock: rewrite its `:root` and `body` selectors to `.app-mock`, so its
tokens and base styles don't reach the rest of the plan. Build that CSS the way the app's own
build does, from the same entry files imported the same way: merging the project's stylesheets
into one Tailwind entry changes them (Tailwind v4 lowers `color-mix()` to its first color). Check a
token or two against the app. Never hand-draw a UI with plain boxes.
A mock's frame fits its content: no fixed heights that leave empty space or cut it off.

### Interactive mocks

<!-- mocks:fit -->
Make a mock interactive where trying it beats reading about it. Pick the lightest level that lets
the user try what's being decided:

1. States: render the real components once per state (busy, failed, empty, each theme), and a
   small script with a switch shows one at a time. A question about how something looks needs no
   more.
2. Behaviour: the real rendered markup and CSS, plus a script for the behaviour the decision is
   about: tick, filter, type, open a menu.
3. Live: when the behaviour itself is the question, bundle the project's real components with fake
   data into `.floorplan/<name>.assets/mock.js` (the project's own bundler, from a script outside
   `.floorplan/`) and mount them in the plan.
<!-- /mocks:fit -->
<!-- mocks:live -->
Mount the project's real components, so the user tries the real thing: bundle them with fake data
into `.floorplan/<name>.assets/mock.js` (the project's own bundler, from a script outside
`.floorplan/`) and mount them in the plan, one per state or option. Step down only when they can't
run in a browser (no web UI, native code): then the real rendered markup with a script for the
behaviour being decided, or a switch between rendered states.
<!-- /mocks:live -->

Plans may load scripts from their `.assets/` folder. When a decision changes the mock, have your
script redraw it from the picked option, and from the recommended one while nothing is checked.

Try first, pick after: a visual option is a `<label>`, so any click on its mock picks it. Mocks
inside options stay static. To let the user try the options, put one interactive preview above the
question with a switch between them (switching picks nothing). The preview is the picture, so the
options right below it are text, not figures: each one's name and what it costs, named as the
switch names it, so the user can tell which option they just tried.

## Decisions

Each question is a `<fieldset data-decision="<id>">` with a `<legend>`. The planner lists them,
saves the answers as the user picks, and sends them with every feedback. Write no script for
them, and no Send or Build button: the planner has both.

```html
<fieldset data-decision="storage">
  <legend>Where do plans live?</legend>
  <label><input type="radio" name="storage" value="local" checked>
    <span>.floorplan/ <span class="recommended">recommended</span>
    <small>Ignored by git, nothing to commit.</small></span></label>
  <label><input type="radio" name="storage" value="docs">
    <span>docs/plans/ <small>Committed with the code.</small></span></label>
</fieldset>
```

- Radios: one answer. Checkboxes: several. A `<textarea>` alone: free text.
- Show what each option costs as plainly as what it gains, in the option itself: a slower path,
  a new field, tests that change. A recommended option that looks free isn't a fair choice.
- Mark the option you recommend with `checked` and `<span class="recommended">`. A pre-checked option is
  only your recommendation: the planner unchecks it and outlines it, and the decision counts as
  answered once the user picks. A script of yours that shows the picked option should show the
  recommended one while nothing is checked. `listen` prints
  untouched ones as `not answered (the plan recommends: …)`; ask again or keep the recommendation
  visible, don't treat it as decided. On `BUILD`, build the recommendation for those.
- `<fieldset data-decision="…" data-required>`: a question with no safe default to build on. Build it
  waits until the user answers it (sends don't). Use it only for those; the rest keep a recommendation.
- When a decision is made, fold it into the plan and remove the question.
- No catch-all "Anything else?" text decision: the planner's message box is for that.
- The user can answer in the plan or in the planner's Decisions drawer; both show the same answer.

### Visual options

When the options are things to look at (logos, layouts, mocks) and no preview above shows them,
the visual is the option: put each inside its `<label>` as a `<figure>`, so the user clicks the one
they want. `planner.css` lays such a label out as a card with a ring when picked; the option's name
is the label's text outside the figure.

Size the layout by the mock's width in the app: side by side (`.grid`) when it's about 360px or
less (a sidebar, a row, a control, a logo); one option per row when it's wider (a screen, a bar
across the window), at the width it has in the app, up to the column's 1152px. A mock must never
clip the part the option is about.

```html
<fieldset data-decision="logo">
  <legend>Which logo?</legend>
  <div class="grid">
    <label><input type="radio" name="logo" value="a">
      <figure><svg …></svg></figure>
      <span>A · Monogram <small>Reads at 16px.</small></span></label>
    <label><input type="radio" name="logo" value="b" checked>
      <figure><div class="app-mock">…</div></figure>
      <span>B · Wordmark <span class="recommended">recommended</span></span></label>
  </div>
</fieldset>
```

## Replies

Keep a reply to a sentence or two: what you changed, or what you need. The user reads it in the
planner, where it peeks over the message box.
