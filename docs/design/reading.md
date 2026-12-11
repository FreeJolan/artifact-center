# Design for reading and discussing artifacts

The viewer becomes a better place to read: contents built from the page's headings with links to each section, the description and tags behind the title, likes, a notice when a newer version is out, fullscreen and bars that hide. Comments get an editor that formats Markdown as you type and takes images. A reader's choice of language follows them across artifacts. It builds on [phase 2](phase-2.md) (comments) and the [later list](later.md) (language versions).

## 0. Scope and acceptance

1. A page or Markdown file with three or more headings gets a contents column in the viewer; a reader jumps to a heading, and copies a link that opens the viewer at that section, also when the heading has no id.
2. A reader hides the viewer's bars (and the app's) and gets them back from a handle; publishers set an artifact to open that way. Fullscreen shows only the artifact.
3. While the latest version is shown, the viewer says when a newer one is published and refreshes to it.
4. The title opens the description and tags; people who manage the artifact also see other artifacts with the same tags.
5. Signed-in readers like an artifact once; the viewer and the lists show the count.
6. Comments are written in a rich editor; images are pasted, dropped or picked, uploaded, shown in the comment and opened large. Agents read them from the CLI as local files.
7. A reader picks the language they read; it is kept in their account (in the browser when signed out).

## 1. Heading navigation

- **Where it is drawn:** in the viewer only, in a column left of the artifact (248 px) that narrows the artifact instead of covering it; below 760 px it floats over the artifact and starts closed. Closed, a tab on the artifact's left edge opens it. The entry script stays silent outside the viewer, as before.
- **Headings of a site:** the viewer's `hello` carries `toc: true`; the entry script then reports the visible h1–h3 outside `nav`, `aside` and `[role=navigation]` (`toc` message: text, level, anchor, whether the anchor was made up, and whether the page keeps contents of its own on screen), and the heading in view as the reader scrolls (`toc-at`). The viewer sends `toc-go` (index and text, so a changed page still finds the heading). Headings are recounted 600 ms after the page changes. Fewer than three: no column.
- **Open or closed:** open, unless the page keeps three or more links to its own headings in a fixed or sticky box. A reader's choice is kept per artifact in the browser (`artc.toc.<id>`).
- **Anchors:** the heading's id, an id or `<a name>` inside it, or the id of a section or article it opens; otherwise one made from its text with the GitHub rule the Markdown preview uses, suffixed when taken. A link to a made-up anchor carries the language shown, because the text differs between languages. When such a link opens, the entry script scrolls to the heading once it appears, until the reader scrolls, clicks or types, or 10 seconds pass. Hash-routed pages get no anchors.
- **Links:** the viewer's own `path` parameter, `?path=/page.html#anchor` (`?path=#anchor` for Markdown), so nothing new is needed to open them.
- **Turning it off:** per artifact (`artifacts.toc`, in the viewer's card and `toc <link> --off`), and per space (`user_preferences.toc` in Settings, `teams.toc` for team admins). The viewer gets `toc` already combined.

## 2. Bars, fullscreen and newer versions

- **Bars hidden:** the app's top bar and the viewer's bar go; a handle at the artifact's top right (with the open-comment count) brings them back. Remembered per artifact in the browser (`artc.header.<id>`). Publishers set the default (`artifacts.collapse_header`, in the viewer's card and `header <link> --off`); a reader's own choice wins, and changing the default clears the publisher's own choice so they see it at once. Only for artifacts shown in the page, not for downloads.
- **Fullscreen:** the artifact area (`requestFullscreen`); opening comments leaves it first. Not offered where the browser cannot.
- **Newer version:** `GET /api/v1/artifacts/:id/latest` returns the latest version of the main line and of each language, with the read rules of the artifact; it records no view and hands out no access. The viewer asks every 30 seconds while in front, and when the tab or window comes back (at most every 5 seconds), and stops when the artifact is gone or not readable. A notice offers **Refresh**; dismissing it hides that version's notice for the session. Refreshing reloads the page, keeps the comments open, and asks first when a comment is being written.

## 3. The card behind the title

- Everyone who can open the artifact sees its full title, description, tags and update time (they were already in the artifact's details).
- People who manage it also get `GET /api/v1/artifacts/:id/related`: for each tag, in the artifact's order, up to three other artifacts of the same space, most recently updated first, none repeated, deleted ones left out, with how many artifacts in the space have the tag. They see these in their own lists anyway. Tags link to the list filtered by them.
- The two viewer settings above, and a link to edit the description and tags.

## 4. Likes

- **Data:** `likes (artifact_id, user_id, created_at)`, one row per person and artifact, whatever the version or language; the count is computed. Deleted with the artifact or the account.
- **API:** `POST /api/v1/artifacts/:id/like { liked }` sets the state (repeating it changes nothing); `GET /api/v1/artifacts/:id/likes` lists who, most recent first (200 at most). Both need a sign-in and read access to the latest version. The artifact's details carry `likes: { count, liked, recent }` (only the count when signed out); lists carry `likes`. Names are shown, email addresses only to readers let in by name, like comment authors.
- **Viewer:** a **Like** button for artifacts shown in the page, the last three faces next to it, and the full list behind them. No notification.

## 5. Images in comments

- **Upload:** `POST /api/v1/artifacts/:id/comment-images` with the image as the body (`image/*`, which a cross-site form cannot send, and the API's Origin check refuses a cross-site request). PNG, JPEG, GIF or WebP by their first bytes (no SVG), up to 10 MiB, by anyone who can read the artifact. Each person may upload 30 a minute and 200 MiB a day, checked under a lock per person so parallel uploads cannot slip past. The row is written before the bytes, so a failure in between leaves something the sweep finds. Stored in the instance's storage under `c/<artifact>/<image>`, whatever bucket the artifact's content is in, and not counted against storage limits, like comments.
- **Serving:** `GET /api/v1/comment-images/:id` to people who can read the artifact, with `nosniff`, a `sandbox` content security policy and `Cache-Control: private, max-age=86400`.
- **Which comments may show them:** a comment body refers to `/api/v1/comment-images/<id>`; creating, replying and editing check that every image referred to was uploaded to this artifact (after undoing what Markdown or a browser would undo: backslash escapes, character references with or without `;`, percent-encoding), and full addresses of this instance are stored as paths. At most 20 images per comment. They are marked used once the comment is written.
- **Showing:** each comment comes with `images`, the ids the server found in it, and the renderer (marked and DOMPurify) shows only those, at those paths, so reading a comment never calls another site or shows an image the server did not check. Tables and headings are allowed too. Images open in a lightbox (arrows between the images of one comment, Esc closes).
- **Deleting:** an image lives while a comment of the person who uploaded it shows it. Editing it out, or deleting the comment (a thread deletes its replies), deletes it, even when someone else quoted it. Images no comment took are deleted a day after upload; purging the artifact deletes its images. The bytes go through the storage deletion queue, so a failed delete is retried by the hourly job.
- **Notifications:** excerpts write `[image]`; webhooks get full addresses and an `images` list.
- **CLI:** `comments` rewrites image paths to full addresses and downloads each image once to `<ARTIFACT_CENTER_HOME>/comment-images/` (readable by the user only, 50 per run), listed per comment as `images: [{ url, file }]`.

## 6. The comment editor

- ProseMirror with the Markdown schema plus strikethrough, bundled with markdown-it into `vendor/comment-kit.js` (built by `pnpm build`, loaded on demand; about 115 KiB gzipped). If it cannot load, comments are written in a text box as before.
- Markdown typed turns into formatting (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, links, `- ` and `1. ` lists, `> `, `# `, ` ``` `, `---`), Backspace right after undoes it; the usual shortcuts; Shift+Enter breaks a line; ⌘/Ctrl+Enter sends. Pasted plain text that reads like Markdown is parsed as Markdown; formatted paste keeps its structure but drops images from elsewhere. Images show at once from a `blob:` address and switch to theirs once uploaded; sending waits for uploads and holds back when one failed meanwhile.
- The text is saved as Markdown (`-` bullets, single line breaks kept). Comments with a table are edited as text, since the editor does not edit tables.
- Inputs are kept across redraws of the panel (so text, cursor and undo stay), keyed by what they are for.

## 7. The language a reader reads

- `user_preferences.content_lang` (null: follow the interface language), set from the viewer's **Language** menu and Settings → Appearance; `localStorage` when signed out. `GET /api/v1/me` returns it.
- The viewer opens `?lang=` when given (shared links keep theirs), then the reader's choice when the artifact has it, else the interface language when the artifact has it and its main line is known to be another language. `?lang=original` pins the main line of unknown language for that link only.

## 8. Not done

- Contents when an artifact is opened directly (outside the viewer): the entry script stays silent there.
- Notifications for likes.
- Showing tables in the editor (they are shown in comments).
