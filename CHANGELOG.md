# Changelog

Every release of Alma 41 (Requisor Learning), newest first. Versions follow
[Semantic Versioning](https://semver.org): MAJOR for changes that break how
people or other systems use the app, MINOR for new features, PATCH for fixes
only. How to cut a release is in [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

### Added
- **Captions for uploaded lecture video** (tutors, only while `MEDIA_PIPELINE` is on and
  `MEDIA_CAPTIONS` is `upload` or `auto`, and in no production build for now): in a lesson's video
  step, the ready video's Captions area lets the video's uploader or a university admin add one
  .vtt or .srt file per language, up to 10, with Replace and Remove for each; a tutor who didn't
  upload the video sees the captions there but can't change them. The app checks and cleans the
  file and serves it itself, and learners turn captions on from the player's own menu. No database
  change beyond the new `media_captions` table listed below.
- **Automatic English captions** (tutors and learners, only while `MEDIA_PIPELINE` is on and
  `MEDIA_CAPTIONS` is `auto`, and in no production build for now): when a lesson's uploaded video
  is ready, the app asks Amazon Transcribe, in the same US region as the video, for English
  captions and adds them as the video's English captions, unless a tutor already added English
  captions (captions added as English (United Kingdom) count as another language). A tutor's own
  file always wins: one uploaded while captions are being made is kept. Replace and Remove work on
  automatic captions as on any file, a removed automatic caption is not made again, and no
  automatic job starts after a tutor removes their own English captions. Across the app,
  automatic captions are asked for at most 50 times in any 24 hours; past that, a newly ready
  video waits until there is room. No database change beyond the new `media_caption_jobs` table
  listed below.
- **Spanish captions by machine translation** (tutors and learners, only while `MEDIA_PIPELINE` is
  on, `MEDIA_CAPTIONS` is `auto` and the new `MEDIA_CAPTION_TRANSLATE` is `on`, and in no production
  build for now): for the video's uploader or a university admin, a ready lecture video's Captions
  area now starts with "Spoken in", English for now, and "Make captions in"; the course's other
  tutors see the captions and the translating lines but can't change the languages. English and
  Spanish are ticked for every video whose first automatic captions job starts after translation is
  switched on, and for a video still waiting for its first job; every other video, including one
  whose tutor added English captions before its first job, starts with only English ticked. Captions
  in the spoken language are made from the video's sound as before, or are the tutor's own file;
  each other ticked language is then translated from them by Amazon Translate, in us-east-2, the
  same US region as the video, caption by caption, each sent as its own line and never joined with
  the next, so each keeps its times. A Spanish file the tutor adds always wins, even one added while
  Spanish is being translated. Adding, replacing or editing the Spanish captions then ends that
  translation at once: nothing goes to Amazon Translate after the part already on its way, and only
  what was sent or on its way counts toward the day's characters. A translated row is marked
  "Translated", with a reminder to check it in the editor, and learners see it as "Español
  (translated)" until a tutor saves it in the caption editor or replaces it; on an edited video,
  where uploading or editing captions still waits, the label stays and Translate again waits too.
  When the English captions change, the Spanish row offers Translate again, and nothing is
  translated again until a tutor asks. Unticking Spanish, or removing it, removes the translated
  Spanish after asking, even once a tutor has corrected it in the caption editor (ticking it again
  makes a new translation). Unticking keeps a Spanish file the tutor added; Remove removes it, as
  before, and unticks Spanish too, so nothing is translated in its place until Spanish is ticked
  again. If a translation fails, the video's uploader or a university admin sees a card with Try
  again while a try is left today and the day's characters allow it; once not, it says to try again
  tomorrow or, except on an edited video, add your own .vtt or .srt file. Each language can be
  translated 3 times per video in any 24 hours, failed tries included, and at most 500,000
  characters are translated in any 24 hours, counted in the app's own database, so each database on
  the same AWS key gets its own 500,000. English captions longer than that are not translated, and
  Spanish waits while a video already has captions in 10 languages. Translations start, and resume
  after an interruption, while someone who manages the lesson has its video step open. Replacing the
  lecture video, or taking it off its lesson, stops a translation still running on the old video. A
  slow upload of the finished Spanish file to storage, or many translations running at once, doesn't
  throw away a translation already paid for: a translation waits up to a minute for its turn among
  the app's own calls to Amazon Translate before it counts as failed. Switching
  `MEDIA_CAPTION_TRANSLATE` off stops new translations but keeps the Spanish captions already made:
  learners still see them as "Español (translated)" and tutors still see their "Translated" mark and
  the reminder to check them, also with `MEDIA_CAPTIONS` set to `upload`. Switch it on only once the
  app's AWS key may call Amazon Translate in us-east-2 and the account's AI services opt-out covers
  all services. It is read at start-up, so a change needs a restart, and it takes exactly `on` or
  `off`: any other value is refused like any bad media setting, which switches lecture video off.
  While `MEDIA_CAPTIONS` isn't `auto` or `AWS_REGION` isn't `us-east-2`, it stays off and the server
  log says so once after each start. Database change below.
- **Caption editor** (tutors, in the Captions area above): Edit on a language's captions opens
  them beside the lesson's video. Change the words and times, add a caption where the video
  stands, delete one, and play from any caption; the video shows your changes before you save.
  Nothing changes for learners until Save captions. No database change.
- **Video editor** (tutors, only while `MEDIA_PIPELINE` is on, and in no production build for
  now): in step 2 of the lesson wizard, Edit video on a lesson's ready uploaded video opens it full
  screen, for someone who may edit the video. Trim the start and end with handles on the timeline
  or typed times; mark a start and an end and cut the part between them; bring an earlier cut
  back, or undo a new one;
  and Play the edit, which skips the cut parts, or Play the original. The preview plays at a lower
  quality than learners see. Save new version makes a new version from the original video
  with the cuts, and Go back to the original makes one from the whole original. Learners keep
  seeing the current version until the new one is ready; meanwhile the video's box says a new
  version is being made, then that it is live, or that it couldn't be made, with Try again. A
  video can have 10 new versions in any 24 hours. Only versions someone asked for count, so
  preparing a new upload doesn't use them up. At the limit, the editor and the video's box say
  when the next one can be made. Close and Escape ask first when cuts would be lost. No database
  change.
- **Removing pauses in the video editor** (tutors, in the video editor above): the editor now
  ends with a Pauses group. Ticking "Remove pauses and dead air" reads the video's sound in your
  browser (on a long video this can take a few minutes, and you can keep editing), finds the
  quiet stretches, says how many it found and how long they run, and leaves them out of the new
  version; Play the edit skips them too. Once the sound has been read, "Pause sensitivity" finds
  more or fewer at once. A version keeps at most 100 parts, so on a long lecture the shortest
  pauses stay in, and the editor says so; Cut this part says when a cut would need more parts. If
  the sound can't be read, the editor says so and whether trying again may help. A new version
  remembers its trim, cuts and pauses, so opening the editor on it again shows its pauses as
  pauses, not as section cuts. No database change.
- **Lecture video in lessons** (learners, only while `MEDIA_PIPELINE` is on, and in no production
  build for now): a lesson's uploaded video now plays in the lesson page with our own control bar
  (below), and finishing it completes the lesson as a YouTube video does. If the video is
  replaced while someone watches, it goes back to the beginning, paused, with the note "This video
  was updated, so it starts from the beginning."; if the tutor edits the video while someone
  watches, it carries on at the same moment with the note "The tutor edited this video, so some
  parts may have moved."; if it can't play, a plain message says why, with one button to try again
  or sign in, and when a playing video waits for fresh playback links, or for new ones after a
  refusal, and they don't come within 20 seconds, it shows that message instead of spinning for
  ever; if it can no longer play because the lesson itself changed, it shows what the lesson is
  now, with the note "This lesson was updated." above a YouTube video, reading or code lesson. On
  iPhones older than iOS 17.1 Safari plays it itself, and full screen opens the phone's own player.
  With `MEDIA_PIPELINE` off, and in
  any production build for now, such a lesson says videos aren't available right now. No
  database change.
- **Our own control bar for lecture video** (learners, only while `MEDIA_PIPELINE` is on, and in no
  production build for now): a lesson's uploaded or recorded video now has our own control bar under
  the picture in place of the browser's controls; the tutor's caption editor and editing preview
  keep the browser's controls. The bar has play and pause, back and forward 10 seconds, a seek bar,
  the time (3:12 / 41:05, and 0:00 before the first play), mute and volume, captions, a speed menu
  from 0.75x to 3x, picture in picture and full screen. Before the first play our own Play button
  sits over the poster, with no loading ring. The captions menu lists Off and each of the video's
  caption languages; captions start off, as before, and the choice stays while the player renews its
  link. Picture in picture shows only where the browser offers it (Chrome, Edge and Safari; Firefox
  shows its own), and only on the full bar. Full screen now puts the whole player in full screen, so
  the bar, the loading and error messages and the notes show there too: the bar sits over the
  picture and hides 3 seconds after the mouse stops while the video plays, but never while it is
  paused, a menu is open or keyboard focus is in the bar, and on a phone or tablet a tap while it is
  hidden only brings it back, without pausing the video. When the tutor replaces or edits the video,
  a learner in full screen stays there and the note shows over the picture (an iPhone's own
  full-screen player still closes for a replaced video). On an iPhone, full screen opens the phone's
  own player. The speed a learner picks carries on to the next lesson in the same browser; on
  iPhones below iOS 17.1 the speeds stop at 2x. While the player has focus, Space or K plays and
  pauses, also just after a click on one of the bar's buttons (Space presses a button only when the
  keyboard put the focus on it); J and L or the left and right arrows go back and forward 10
  seconds; the > and < keys change the speed; M mutes, C turns captions on or off and F switches
  full screen; a key held with Ctrl, Alt or Cmd is left to the app. The keys keep working after our
  Play over the poster is pressed, also with K or Space, and after the bar hides in full screen.
  Every control shows keyboard focus as a white ring, which stands out on any university's colours;
  the seek bar is easier to hit on a touch screen; and while the seek bar has the focus, the time a
  screen reader hears from it changes only when the video jumps, starts or stops, not every second,
  while a screen reader that reaches it without moving the focus there, as VoiceOver on an iPhone
  does, hears the current time. The bar takes one of three looks by the player's own width, in the
  page and in full screen, so no button is cut off at the player's edge. From about 656 px at the
  usual text size it has the full row. From about 568 px, as in a 1280 px laptop window with the
  course contents beside the video or on a larger phone held sideways, a middle bar keeps Mute and
  the volume slider but has no picture-in-picture button, and its quality button reads just "Auto"
  (or the size picked, as "720p"). Narrower players, as on a phone or an iPad held upright, get the
  phone bar, with the times under the seek bar and no volume or picture-in-picture button; its
  menus open at the row's right end so none is cut off. Where even its row would be cut, in a
  320 px window or on a phone narrower than 425 px with the app's Larger text, its captions, speed,
  quality and full-screen buttons move to a second row, whose menus open at that row's right end
  too, and the bar grows by that row. Each width
  is larger with the app's Larger text or a larger browser font, which make the buttons bigger, and
  a little larger in full screen, where the bar sits further in from the sides. The player reads its
  exact width from the start, so the page under the player doesn't move and the bar doesn't change
  look just after the page draws. If the keyboard was on a button a narrower bar leaves out, as when
  leaving full screen, it moves to the video, so Space and the player's keys keep working; when the
  buttons move to a second row, it stays on its button. No database change: the speed is kept in the
  browser's local storage, under `requisor-player-speed`.
- **Quality menu for lecture video** (learners, only while `MEDIA_PIPELINE` is on, and in no
  production build for now): our control bar has a quality button after the speed. It shows what
  Auto is playing, as "Auto (720p)", or the size the learner picked, as "720p"; before the video
  starts it reads "Auto", and on the middle and phone bars it reads just "Auto" (or the size picked)
  while its menu still says what Auto plays. The button shows once the video's list of sizes has
  loaded, a moment after the page opens. Its menu lists Auto, then the sizes the video is made in
  that the screen can show, highest first: a 1366x768 laptop gets 720p and 360p, and a 1080p screen,
  also at 125% scaling, gets 1080p too. The menu checks the screen again each time it opens, so
  moving the window to a bigger screen adds 1080p. Auto picks by the connection and never above what
  the screen can show. A size the learner picks plays within seconds without stopping the video, and
  stays while the player renews its link, until they pick Auto again; each new video starts on Auto,
  and the choice is never stored. The menu works as the speed and captions menus do, with the mouse,
  touch or keyboard; no key opens it. A video with only one size has no quality button, and neither
  has video on iPhones older than iOS 17.1, which Safari plays itself. No database change.
- **Uploading lecture video** (tutors, only while `MEDIA_PIPELINE` is on, and in no production
  build for now): step 2 of the lesson wizard has an Upload video tab, between YouTube link and
  Record. Choosing or dropping a video file checks its type, size and length in the browser,
  saves a new lesson as a draft without closing the wizard, and starts the upload. The tab then
  shows the upload's progress, its processing and the ready video, and the other steps stay
  usable while it runs. Choosing a file for a lesson that already has a video first asks "Replace
  the current video?", and a file or upload that is refused says what happened and what to do
  next. If an upload stops because the connection dropped or the server had a problem, the tab
  says why and offers Retry, which carries on from the parts already sent, and Cancel upload. It
  also says when the server refused the file once it was sent, or when a newer video replaced the
  upload. A video that failed to process can be tried again. A video can be replaced, after a
  question when learners would switch, and one still processing can be removed at once. Removing
  a lesson's ready uploaded video asks first and takes effect when the lesson is saved; until
  then, Keep the video undoes it. Switching a lesson from its uploaded video to a YouTube link, an
  AI video, a text lesson or a code tutorial asks first; the video is removed when the lesson is
  saved, and coming back to Upload video or Record undoes the switch.
  An upload still sending from this tab pauses at the switch and carries on when you come back,
  or when you close the lesson without saving. When another upload for the lesson is waiting, the
  tab asks before replacing it. A video found to be too long while processing says so. While a
  lecture video uploads, closing or reloading the tab, or a link that loads a new page, first
  brings up the browser's own "Leave site?" warning (on desktop browsers; iPhone and iPad Safari
  never show it). Logging out from the menu still stops the upload without asking. While a
  lesson's uploaded video is still uploading or processing, saving the lesson keeps what learners
  see now, its YouTube video or its text, and the Upload video tab says so. Once the video is
  ready, the tab asks for one more save, which switches a text or code lesson to the video. A
  ready uploaded video counts as the lesson's video when publishing; while a lesson's first video
  is still on its way, the publish step shows "Video (still processing)" and asks for the lesson
  to be saved as a draft until it is ready. A video upload counts as activity, so you stay signed
  in while it sends, for up to 4 hours 30 minutes after you last used the page. With lecture
  video on, the recorder adds a take to the lesson itself: after Stop, "Use this take for the
  lesson" uploads it from the recorder's tab, first asking "Replace the current video?" when the
  lesson already has one, and shows how far the upload has got until it is uploaded. Opening the
  recorder for a new lesson saves the lesson as a draft. While a take isn't uploaded, closing or
  reloading the recorder's tab brings up the browser's own "Leave site?" warning. The Record tab
  no longer lists the YouTube steps, and the lesson's tab no longer gets a copy of the take to
  tidy up or trim; a take is trimmed with Edit video on the Record tab once it is the lesson's
  ready video. The Record tab then shows the lesson's recording: while it uploads from the
  recorder's tab, how much the server has, then its processing with Record again, and the ready
  video as the Upload video tab shows one, with Edit video, Record again, Remove and the Captions
  area; Remove chosen on either tab shows on both until the save. After Save new version, the box
  says a new version is being made, and Edit video and Record again wait until it is live or
  couldn't be made.
  In a course that is still an unsaved AI draft, uploading and the recorder are off until the
  course is saved.
  If a take's upload stops, for example when the connection drops, the recorder says why and
  offers Retry, which carries on from the parts already sent, and Download a copy (Cancel upload
  stops a take while it uploads); Record again and Back to the lesson ask before a take that
  isn't uploaded is lost; and a take longer or bigger than lecture video allows says so before
  anything uploads. With lecture video off, step 2, the recorder and the publish step look and
  save as before. No database change.
- **Recorder: trim the start and end of a take before it uploads** (tutors, only while
  `MEDIA_PIPELINE` is on, and in no production build for now): after Stop & review, a Trim before
  upload area beside the take sets where the lesson's video starts and ends, with the video editor's
  controls: handles on the timeline, typed times with 0.1 s nudges, and Set start here and Set end
  here. Play the edit plays the trimmed part, and Reset puts both ends back. Once something is
  trimmed, Use this take for the lesson says what will happen: the whole take uploads, and learners
  see only the trimmed part, from the first version they see; the upload and done screens say the
  same, and a Retry sends the same trim. A take left untrimmed uploads exactly as before. The whole
  take is kept: once the trimmed version is live, the app makes a lower-quality full-length copy in
  the background, for Edit video and automatic captions, so Edit video can bring trimmed seconds
  back later. A take over the length or size cap gets no trim area and still can't be uploaded. No
  database change: the trim is stored in the take's first version, and its copy is an ordinary
  transcode render.
- **Privacy policy page** (everyone, signed in or not, at `/privacy`): documents every category of
  data the Activity tab collects (sign-in events, page views, location, device, AI usage), who can
  see it, lawful basis, third-party services (ipapi.co and Google OAuth among them), user rights,
  and cookie details. The Activity tab footer now links to it. No database change.
- **Lecture video playback, server side** (only while `MEDIA_PIPELINE` is on): a signed-in person
  who may watch a lesson gets a playback session for its uploaded video, then its poster, HLS
  playlists and decryption key from three more routes. The playlists sit behind a short-lived
  signed link for that person, lesson and video, and their segment links never outlast it; the key
  goes only to the same signed-in person. Once a video is replaced or removed, its playlists and
  key are refused at once; someone already watching may keep seeing the old video until their
  player next renews its links, within the signed link's life (10 minutes by default). Each route
  has its own limit per minute, and the playlist route a lower one for each quality's playlist
  than for the master playlist. Browsers and proxies never store sessions, playlists or keys; the
  server signs each quality's playlist once per signed link and reuses it until that link expires.
  Every session goes into the media audit log, and log lines never hold a link, a token or a key.
  With the pipeline off the routes answer 503. In any production build (`NODE_ENV` production),
  the live site included, they answer 503 even with it on, until per-account limits on video
  processing exist, and the server log names `MEDIA_PIPELINE`; elsewhere they work only on a
  server started with `npm run dev:local`. While the pipeline is on, the app's content security
  policy also allows the two media buckets, for uploads and playback; otherwise it is unchanged.
  No database change.
- **Lecture video uploads, server side** (only while `MEDIA_PIPELINE` is on): a tutor or admin
  who manages a lesson's course can upload a lecture video for it. The file goes in parts
  straight to storage through short-lived signed links, each fixed to its part's size, and only
  the person who started the upload can pick it up again after a dropped connection, finish it or
  cancel it. Finishing checks every part and that the file is a video container, then starts
  processing it for streaming. A video longer than 4 hours is refused, and processing never runs
  past that limit; the files of a refused video, or of an upload cancelled while it sends, are
  deleted from storage, but a video cancelled after it is sent stays in storage. A lesson's status
  route says whether its video is uploading, processing, ready or failed, checking on a processing
  job when asked, and a failed video can be processed again. When a replacement goes live, the
  video it displaces goes into the media audit log as removed. An upload not finished within 3
  days of starting counts as gone, since storage discards it. The video's file name is shown
  to the lesson's managers only (learners never see it), and is cleaned before it is stored: any
  folder path, control characters, zero-width spaces and invisible direction marks are removed,
  the Arabic letter mark (U+061C) among them, so these can't be used to make a name look like
  another; tabs, line breaks and runs of spaces become one space; and it is cut to 200
  characters. The zero-width non-joiner and joiner (U+200C and U+200D) stay, since Persian and
  Indian-script names and emoji need them. A name left empty, or holding only those joiners and
  spaces, is stored as no name. Every route checks who is asking before anything else and has its
  own limit per minute. With the pipeline off they answer 503. In any production build
  (`NODE_ENV` production), the live site included, they answer 503 even with it on, until
  per-account limits on video processing exist; elsewhere they work only on a server started with
  `npm run dev:local`. No database change beyond the new tables listed below.
- **Uploaded lecture video in courses** (only for lessons with an uploaded video, which a tutor
  can add only while `MEDIA_PIPELINE` is on, and in no production build for now): course reads
  hide the older YouTube link of a lesson whose uploaded video is live, and mark the video ready
  to play once it is. Course exports (the Canvas package and the course file) leave the old link
  out too, so a re-import gets the placeholder, and proposal preview links show no video for such
  a lesson for now. The AI assistant counts a ready uploaded video as the lesson's video when it
  lists lessons or publishes one, and a YouTube link it proposes, once confirmed, replaces the
  uploaded video. Saving a course removes the uploaded video, live or not yet live, from
  lessons it deletes, turns into a reading or code tutorial, or marks for removal. Only that
  course's lessons are touched, a save that fails removes nothing, each live video removed goes
  into the media audit log under the person saving, and the files of a live, processing or failed
  video stay in storage, while an upload still sending is ended. The
  course page and the tutor's and the admin's lesson lists show the poster of a lesson's ready
  uploaded video as its picture, unless the tutor gave the lesson its own; where the poster can't
  load (for example while `MEDIA_PIPELINE` is off, and in any production build for now) they show
  the tile they show today. For such a lesson the tutor's and the admin's lists stop saying "No
  video yet" or "Needs video", and the admin's says "Uploaded video". No database change.

Database: three new tables, `course_preview_links`, `lesson_quizzes` and
`quiz_attempts` (additive; the app also creates them on first use). Nothing
existing changes.

Database: five new tables for lecture video, `media_assets`, `media_upload_parts`,
`media_renders`, `media_audit` and `lesson_media`, with four indexes (one on `media_assets`,
two on `media_renders`, one on `lesson_media`) and a check on `media_audit` that a `detail` is
given for every refused attach and for nothing else (additive; the app also creates them on
first use, whether or not `MEDIA_PIPELINE` is on, and `npm run db:migrate` creates them too).
Nothing existing changes.

Database: a new table for lecture video's captions, `media_captions`: one row per video and
language, with a unique file id and checks on its source (upload or transcribe) and caption
count (additive; the app also creates it on first use, and `npm run db:migrate` creates it
too). The caption upload route (used by the captions area and the caption editor) and
automatic captions write to it. Nothing existing changes.

Database: a new table for automatic captions' jobs, `media_caption_jobs`: one row per Amazon
Transcribe job, plus at most one 'skipped' row per video when its first check found the
tutor's own English already there, with the video, the full-length copy it read, its status and
a fixed error code, and two indexes (one finds a video's newest job, the other lets a video
have one running job at a time) (additive; the app also creates it on first use, and
`npm run db:migrate` creates it too). Only automatic captions write to it. Nothing existing
changes. New dependency:
`@aws-sdk/client-transcribe` 3.1163.0, pinned like the other AWS SDK packages; only automatic
captions call it.

Database: two new tables for caption languages, `media_caption_settings` and
`media_caption_translations` (additive; the app also creates them on first use, and
`npm run db:migrate` creates them too). `media_caption_settings` has one row per video, removed with
it: its spoken language, its ticked languages, those whose translation is still to start, and
whether its automatic captions in the spoken language were removed. `media_caption_translations` has
one row per translation try, with a unique file id: the file it was made from and the file it made,
its status, with a fixed error code when it failed, and the characters it reserved and sent against
the day's cap, with checks on the status, the error code and the characters. Like
`media_caption_jobs`, it has no foreign key to the video, so paid work stays in the day's count
after a video is deleted. Three indexes on it: one finds a video's newest translation per language,
one lets a language have one running translation at a time, and one sums the day's characters.
Translated captions are listed in `media_captions` like automatic ones. A video's settings row is
written the first time its languages matter: a change in "Make captions in", a first automatic
captions job that starts while translation is on, or a translation. Removing or replacing a video's
automatic English captions also records that, and removing captions in any other ticked language
unticks it, even while translation is off, so switching it on later reads them right. Nothing else
existing changes. New dependency: `@aws-sdk/client-translate` 3.1163.0, pinned like the other AWS
SDK packages; only caption translation calls it.

### Fixed
- **Downloaded submissions keep their file names** (learners and tutors): a downloaded assignment
  submission keeps its file's real name, spaces and accents included, instead of showing %20 and
  other codes. No database change.
- **New courses with long titles** (tutors and admins): a course whose title is longer than 50
  characters can now be created from the New category / course form, and a second course with the
  same long title gets its own address too. Its web address is cut to 80 characters and its first
  tag to the title's first 50. The admin form now limits the title to 160 characters and the
  tagline to 400, like the tutor's. No database change.
- **Video editor: Cut this part says why it is off** (tutors, only while `MEDIA_PIPELINE` is on,
  and in no production build for now): when the end mark is less than half a second after the
  start mark, or before it, as happens when Mark start and Mark end are pressed without playing
  the video, Cut this part now says "Play or drag to where the part ends and mark it again: a cut
  must be at least half a second long." Before, it stayed grey without a word. No database change.
- **Captions on an edited lecture video** (learners and tutors; only with `MEDIA_CAPTIONS` set to
  `upload` or `auto`, on a video edited in the video editor above): once an edit of a lesson's
  uploaded video goes live, its captions now move to match the cuts instead of disappearing.
  Captions wholly inside a cut part are left out, and one that runs into a cut stops where the cut
  starts. A caption that runs into or across a cut keeps all its words, including any spoken in
  the cut part. Tutors see the moved captions in the Captions area with Remove only; uploading or
  editing captions on an edited video still waits, though with `auto` automatic English captions
  can still be made for it, from the original video. No database change.
- **Signed out while recording** (tutors): recording a long lesson no longer signs you out. While
  the recorder is recording, no open tab signs you out for inactivity and your sign-in is renewed
  every 10 minutes, for up to 4 hours 30 minutes after you last used the recorder's tab or its
  floating window. A paused take does the same for up to 1 hour, and so does a take that has
  been stopped but not yet uploaded (with lecture video on). After that the usual sign-out for
  inactivity applies again. No database change.
- **Signed-out messages** (tutors, only while `MEDIA_PIPELINE` is on, and in no production build
  for now): when an upload stops, or the recorder's upload or the caption editor's save is
  refused, because you were signed out, the message no longer says to sign in again in a new tab
  and come back: leaving the tab, or opening the app in another one, ends the page, and the
  upload, the recording or the unsaved captions with it. The Upload video tab now says to choose
  the file again once you're signed in; the recorder says to download a copy first and add it on
  the lesson's Upload video tab; the caption editor says to copy out the changes you want to keep.
  No database change.
- **Course editor after a lesson save** (tutors): saving a lesson no longer reloads the whole
  course editor. The "added to the course" note now shows, a failed quiz or rubric save keeps the
  lesson form open with its message (unless that save moved the lesson to another module), and
  course details you were typing are kept. Once a new lesson's save goes through, its form also
  shows it as saved: the lesson's title, its Draft or Published label, and for a published lesson
  the "Move to drafts" and "Save changes" buttons. No database change.
- **The assistant and draft lessons**: asked to find or explain a lesson, the assistant gave any
  tutor, on the published courses they can see, and a university admin, on the platform's
  courses, other tutors' draft and scheduled lessons, with their text, video transcript and
  assignment, and the first 2,000 characters of a sponsor's confidential (NDA) brief without
  signing the agreement. On a course the person can't edit, the assistant now lists and reads
  only what learners get: live lessons, and no brief behind an NDA. The course's owner and the
  admins who manage it still get every lesson and the brief, as before. No database change.
- **Admin lesson form and uploaded videos** (admins; only for lessons with an uploaded video,
  which can be added only while `MEDIA_PIPELINE` is on, and in no production build for now): in
  the admin Courses & Lessons tab, a lesson that plays an uploaded video now says so under its
  YouTube field, which before stayed empty with no word of the video, and a YouTube link pasted
  there replaces the uploaded video when the lesson is saved. Before, the link was stored but
  hidden, learners kept the uploaded video, and the next save of the course dropped the link. No
  database change.
- **Older Safari**: the app was built only for Safari 16.4 and later, so on older Safari (Macs,
  iPhones and iPads not updated since March 2023) its pages showed but didn't respond. It is now
  built for Safari 15 and later. No database change.
- **Join requests**: every database migration, which runs on each deploy, approved every
  waiting request to join a university or company without an admin. Requests now wait for an
  admin's approval again. People approved this way stay members. No database change.
- **Comments and reviews**: anyone signed in could read the comments of any lesson and the
  reviews of any course, other universities' and drafts included, and post into them, given a
  lesson id or a course link. Each now answers only for lessons and courses the person may
  open, and answers as if the others didn't exist. No database change.
- **Assistant lesson edits**: giving the assistant a YouTube link for a lesson deleted the
  lesson's text (the reading below a video, or all of a text lesson's text), and the
  confirmation didn't say so. The text now stays, as the reading below the video. The
  confirmation now also says when an edit removes the lesson's video, the reading below a
  video, an attached reading file or a graded submission requirement, or makes the lesson's
  text or assignment shorter, and reads those lines out when the card is spoken. No database
  change.
- **Admin lesson edits**: saving a lesson from the admin Courses & Lessons tab took it out of
  its module, deleted the reading below a video for good, and published a draft or launched a
  scheduled lesson at once. The form now keeps everything it doesn't edit, and a text lesson
  switched to video keeps its text as the reading below the video. No database change.
- **The assistant and submissions**: asked about submissions (for example "What needs
  grading?"), the assistant showed a university admin learners' names, marks and assignment
  briefs from other universities' courses too. It now lists, opens and proposes grades only for
  submissions in courses the person owns or manages, as the grading pages do. No database
  change.
- **Admins' course list**: for a course an admin neither manages nor owns (for a university
  admin, the platform's courses), the list now holds what learners get: no draft or scheduled
  lessons, no tutors' AI guardrails and no briefs behind an NDA, and such a copy can never be
  saved back over the course. Courses they manage or own still come whole, so editing them is
  unchanged. No database change.
- **Higher contrast on YouTube lessons**: when a YouTube video can't be embedded, the grey line
  explaining why now stays readable with Higher contrast on, instead of turning dark grey on the
  black cover. No database change.
- **No more flash of other courses**: Learning Paths and the sidebar showed the seven built-in
  courses for a moment on every load, unpublished ones included, before the real list arrived.
  Pages now wait for the real list, with placeholders, and a course or lesson link no longer
  flashes "not found" while it loads.
- **Admin lesson edits kept the assignment intact**: saving a lesson from the admin panel
  erased its points, due date and AI guardrails; they are now kept.
- **Courses the AI makes open in the editor**: a course the assistant creates opens
  straight away in My Courses, ready to change, and the chat closes so it's in view; the
  card's button goes back to it. An AI course draft ("Review in course editor") now opens
  at its editor rather than the top of the course list.
- **Program Builder assistant**: asking it to build from discovery notes could end in
  "returned an empty response". The suggestion now asks for the notes straight away, and
  an empty AI reply is retried once before anything is shown.
- **Course share links on the live site**: `/c/<course>` sent people to the server's
  internal address (`localhost:5000`) instead of the course.
- **Program Builder documents, long ones**: the chosen colour showed only on section
  headings, so pages of curriculum looked uncoloured. Module titles and the pricing
  table now use it, every page has a band in the theme colour (PDF and Word), and PDFs
  print the exact colour. Modules and the pricing table no longer split across pages.

### Added
- **Drag and drop lessons** (tutors): in a course's "Modules & lessons", drag a lesson by its
  handle to any place: before or after another lesson, into another module, or onto a module
  to put it last there. The up and down arrows and the module picker still work.
- **Branded assignments** (tutors): a fifth way to assess a lesson in step 3, for work a
  company sponsors. It is one brief for all or a brief per learner, as before, with the
  sponsor's name, logo, banner, colour and up to four links shown throughout: at the top
  of the assignment, in its colour, and in learners' Submissions and the grader.
  Optionally, learners sign a confidentiality agreement (an editable template filled with
  the brand's name, not legal advice) before they can read the brief, get their own AI
  brief or hand in; until then they see only the brand, title, due date and points. The
  brief isn't sent to learners' browsers before they sign, and the AI assistant won't
  reveal it. Each signature keeps the exact text agreed to; changing the text asks
  learners to sign again; tutors see who signed and when. Database: adds
  `course_lessons.assignment_brand` and an `assignment_nda_signatures` table.
- **University themes** (super admins): Admin → Universities → Theme. Quickest:
  describe the feel in a few words ("a bit of red mixed with brown") and the AI picks the
  colours and font, made readable automatically; or pick one of eight ready-made styles.
  Customise every detail sets a
  university's main and secondary colours, page background, sidebar and top bar, and font
  (one of eight hosted on the site, or the university's own uploaded as WOFF2, WOFF,
  TTF or OTF, checked to be a real font file), with a live preview, warnings for colours that would be
  hard to read and a darker shade to use instead, and Reset to Requisor. Its tutors,
  learners and admins see it on every app page after signing in, applied before the
  page shows. Public pages, super admins and other universities keep Requisor's look.
  Database: adds `universities.theme` (nullable) and a `university_fonts` table. The home page plan is in
  `docs/plans/university-theme-home-page.md`.
- **University layouts** (super admins): in the same Theme panel, "Layout and navigation"
  sets the sidebar's side (left or right, the mobile menu too), its style (light, tinted
  with the main colour, or dark) and whether it starts collapsed; renames, reorders and
  hides menu items (the dashboard always stays; hiding only takes an item off the menu);
  and picks what the top bar shows: search, XP, the tutor/student badge, the university's
  logo, and a shorter bar. Stored in the same theme, so no database change; ready-made
  styles and AI suggestions change colours and font only and keep the layout.
- **Program Builder course picker**: "Start from one of your courses" is sorted A to Z
  in Published and Drafts sections, with each course's lesson count.
- **Several logos on Program Builder documents**: up to four, side by side at the top
  of the proposal and blueprint (PDF and Word): the platform logo plus your own, each
  removable. Added logos are shrunk and kept in the browser; existing logo settings
  carry over.
- **Graded quizzes** (tutors and learners), modelled on Canvas Classic Quizzes: a
  fourth way to assess a lesson in step 3 of the lesson wizard. Ten question types
  (multiple choice, true/false, multiple answers, fill in the blank, fill in
  multiple blanks, multiple dropdowns, matching, numerical, essay, text), with
  points, feedback, and settings for due date, time limit, attempts, the score
  that counts (highest, latest, average), shuffling, one question at a time, and
  when learners see their results and the correct answers. Learners take quizzes
  on the lesson page; answers save as they go, a timed quiz hands itself in when
  time runs out, and everything is scored on the server (answers never reach the
  browser). Partial credit works as in Canvas. Quizzes show in the learner's
  Submissions (still to do, and scores) and in Check assignments, where tutors
  give points for essay answers. Each attempt keeps the quiz as it was, so later
  edits never change a grade.
- **Canvas quizzes import completely** (IMSCC import API): every supported
  question with its answers, points and feedback, and the quiz's settings and due
  date, as a lesson whose step 3 is the quiz.
- **Reading below the video** (tutors and learners): a video lesson can now have a
  reading under the video (step 2 of the lesson wizard, for YouTube, recorded and AI
  videos), up to 20,000 characters. No database change: lessons already had a body.
- **Formatted lesson readings**: readings (text lessons, code tutorials and the new
  video readings) now show smaller headings, numbered and nested lists, clickable
  links, quotes, dividers, simple tables and images. Links work only for https,
  mailto and the app's own pages, images only from https or our file store, and
  nothing in a reading is ever run as HTML. Chat replies are unchanged.
- **IMSCC import API** (`services/imscc-api`, not yet connected to the app): a
  Python service that reads a Canvas export and returns each lesson split by the
  wizard's steps, with pages that have a video becoming video lessons with their
  full, formatted reading below.
- **Program Builder: start from one of your courses**: pick a course you already
  teach and its modules, lessons, outcomes and assessment become the program's
  curriculum, ready for an employer proposal (PDF or Word). No extra draft course
  is made, and edits in the builder change the proposal only, not the course.
- **Proposal preview links**: for a program built on one of your courses, tick
  the modules the proposal's readers may open and make a link (`/p/<code>`). It
  goes into the proposal (screen, PDF and Word). Readers need no account and see
  only those modules' published lessons (video, description, key takeaways);
  the other modules show as locked titles. Nothing else is sent to them: no
  resources, assignments, quizzes, tutor or course details, and the page makes
  no requests for app data. Links last 15 days, can be turned off at any time,
  and count their views. The link's code is random and only its hash is stored.
- **All your preview links** (Program Builder): every preview link you've made,
  across all your courses, in one list: who it was for, the course and modules it
  opens, open/expired/turned off, views and when it was last opened, with
  Turn off. Filter by course, or show only open links.
- **Course share links**: a Share button on the course page and in the course
  editor gives a short link (`/c/<course>`) to copy or send. Whoever opens it signs
  in first (or signs up) and is then taken to the course. The link grants nothing:
  the course still shows only to people allowed to see it (drafts and other
  universities' courses stay hidden), and sign-in only ever returns to a page
  inside the app.
- **Hide modules** (tutors): tuck modules away in a course's "Modules & lessons"
  list, with Show hidden; learners still see them.

### Changed
- **The recorder's review card is wider** (tutors, only while `MEDIA_PIPELINE` is on, and in no
  production build for now): after Stop & review, the take sits beside its trim in a card 1024 px
  wide, with Use this take for the lesson right under the trim; in a window under about 900 px wide
  it goes to one column. A take that can't be trimmed (under a second long, or over a cap) keeps the
  narrower card. Every card after Stop & review now scrolls from its top when the window is shorter
  than the card. No database change.
- **Edit video waits for a trimmed take's copy** (tutors, same): on the Record and Upload video
  tabs, while a take trimmed in the recorder is being made ready for editing, Edit video is switched
  off, with the line "Getting the whole take ready for editing, usually a few minutes."; Record
  again (Replace video on the Upload video tab) and Remove stay on. A copy that can't be made shows
  the same line while the app tries again. No database change.
- **Video editor: a better trim** (tutors, only while `MEDIA_PIPELINE` is on, and in no production
  build for now): the two Trim sliders are gone. Drag the start and end handles on the timeline,
  and the video shows that spot; a handle moves only once the pointer has moved, so pressing one
  never shifts a time. Or type a time under "Start at" or "End at": Enter sets it and shows it in
  the video, and moving on to another control sets it and leaves the video where it is, so "Set
  start here", "Set end here", Mark start and Mark end pressed straight from a time box still use
  where the video stood. Or nudge either by a tenth of a second with "−0.1 s" and "+0.1 s"; a
  nudge that can't go further is dimmed but keeps the keyboard's place. "Set start here" and "Set
  end here" use where the video stands, as Mark start and Mark end do for a cut. The handles take
  the arrow keys too, a tenth of a second a press or a whole second with Shift, and Home and End,
  and tell a screen reader how far each can go. When the two handles meet, the one that can still
  move is on top. Clicking the timeline moves the video there. Times show tenths, such as 0:05.0,
  with the hours first from an hour on, such as 1:02:41.0. A time that can't be read, or lies past
  the video's end, goes back to the last good one, and so does Escape; the start stays at least
  half a second before the end, as before. The save bar's summary still shows whole seconds, and
  what a new version is made from is unchanged. No database change.
- **Video editor: Save new version** (tutors, only while `MEDIA_PIPELINE` is on, and in no
  production build for now): the button that makes the new version is now called "Save new
  version". It sits in a bar under the editor's heading, above the video and Trim, with "Go back to
  the original" and the day's limit. The bar stays at the top as the editor scrolls, so Save is in
  view at any window height. While Save is off, the bar says why: "Trim, cut or remove pauses to
  make a new version.", or "This edit keeps nothing. Bring back or undo a cut to make a new
  version.", or, when Save would be on but the pauses are still being found, that it is ready once
  they are. After a change it says what Save will make, for example "Start 0:05 · End 2:20 · New
  length 2:15", counting the pauses and sections cut. While the version is being started it says
  "Making the new version…", and a failed save or the day's limit shows its card just under the
  bar. The box under the video, with its heading and its sentence, is gone. What a new version is
  made from, and when the editor closes, are unchanged. Edit video on the Record tab opens this
  same editor. No database change.
- **Lecture video quality** (learners, only while `MEDIA_PIPELINE` is on, and in no production
  build for now): Auto quality now stops near what the screen can show. A screen gets 1080p when
  its long side is at least 80% of 1920 pixels and its short side at least 80% of 1080, however a
  phone is held, so a 1366x768 laptop stops at 720p while a 1600x900 or larger screen keeps 1080p,
  and 720p is never held back. In Chrome, Edge and Safari 26.4+, page zoom counts too: a 1080p
  screen keeps 1080p down to 80% zoom, and a zoomed-in page counts as a bigger screen, so a
  1366x768 laptop at 125% zoom gets 1080p. When the video's links renew during playback and the
  same video carries on, the player now starts from the connection speed it had measured instead of
  guessing again from the top quality. When the video is replaced while someone watches, the new
  video now keeps the speed they were watching at, however they set it, and once the player has put
  a speed back after a renewal or an error, the video reloading itself later no longer drops it to
  normal speed. On iPhones older than iOS 17.1, which play the video in Safari's own player,
  quality is unchanged, but a replaced video keeps the speed there too. No database change.
- **Next.js 16.4.6** (everyone): the framework moves from 16.4.2 to 16.4.6, the version main moved
  to on 7 Dec, pinned to that exact version. It includes the security fixes Next.js released in
  16.4.5. No database change.
- **Captions area: automatic captions and edited videos** (tutors; only while lecture video is
  on: `MEDIA_PIPELINE` on, and never in a production build for now): with `MEDIA_CAPTIONS=auto`,
  the area says while English captions are being made from the video's sound and when they are
  done. An automatic row is marked "Automatic", with a reminder to check its names and terms in
  the editor, and a video with no speech says so. An English file uploaded meanwhile is used
  instead. If the captions couldn't be made, the area says so with Try again: up to 3 tries in 24
  hours for each video, the first automatic one included; once they are used up, it says to try
  again tomorrow or, except on an edited video, to add your own .vtt or .srt file. Remove's
  question now says what happens to automatic captions. A video whose edit is live lists its
  captions with Remove only, under "Captions were moved to match your cuts." and why nothing else
  can change; a file refused because an edit went live says so. While a new version of the video
  is being made, nothing in the area can change captions until the version is live or couldn't be
  made. The edited list and the wait apply with `MEDIA_CAPTIONS=upload` too. No database change.
- **Recorder teleprompter, voice follow** (tutors, only while lecture video is on: `MEDIA_PIPELINE`
  on, and never in a production build for now): under the residency setting's default, `us-only`
  (`MEDIA_RESIDENCY`), the teleprompter now starts with voice follow off, because the browser's
  speech recognition may send what the tutor says to the browser maker's servers. The tutor can
  still turn it on with Voice. `MEDIA_RESIDENCY=off` starts it on, as before; with lecture video
  off nothing changes. No database change.
- **Recorder: no tidy-up or YouTube posting under the US-only rule** (tutors, only while lecture
  video is on: `MEDIA_PIPELINE` on, and never in a production build until per-account limits on
  video processing exist): under the residency setting's default, `us-only` (`MEDIA_RESIDENCY`),
  the lesson wizard's Record tab no longer offers to tidy a recording up (Auphonic, or its demo),
  and the app no longer posts videos to YouTube or connects a YouTube channel, for recordings and
  AI videos alike. The server refuses both, not only the screen. Tutors can still download a copy
  of a recording, upload it to YouTube themselves and paste the link. `MEDIA_RESIDENCY=off` brings
  both back. No database change.
- **Lessons without a video** (everyone, whether or not `MEDIA_PIPELINE` is on): they now say
  "Video coming soon" and "This lesson doesn't have a video yet.", instead of telling learners how
  to paste a YouTube link. No database change.
- **Node.js 20.12 or later** (whoever deploys the app): the app now asks for Node 20.12 or
  newer (`engines` in `package.json`). The AWS libraries behind lecture video need Node 20, and
  the media check against AWS (`npm run test:media-smoke`) reads its settings with a feature
  added in Node 20.12. Check the host's Node version before deploying. No database change.
- **Course saves answer with the stored course** (the course API, whether or not `MEDIA_PIPELINE`
  is on): saving changes to a course now answers with the course read back from the database
  instead of the course as sent, or with 404 "Course not found." if it can't be read back; creating
  a course still answers with the course as sent. A lesson in a save may also carry `media`, which
  is ignored, and `removeVideo`, true or false. Nothing else changes for courses without uploaded
  video. No database change.
- **Smoother pages**: the course list is now requested as the app opens, alongside the
  sign-in check instead of after it (the server still decides what each account sees). Pages
  fade in once and everything on them appears together: the app-wide second fade, the
  staggered one-after-another entrances, the sections and cards sliding up, and the list rows
  sliding around when a list changed are gone. Value animations (progress rings, charts) stay,
  and "reduce motion" still turns all motion off.
- **AI video is for super admins for now**: the lesson wizard's AI video tab shows "Coming
  soon" to tutors, and the AI video API refuses anyone else, since each render is charged.
- **AI video waits**: past the estimate, tutors are asked to be patient and told not to
  start again, since each video is charged. The estimate now comes from our own
  renders and shows before making the video. The AI writes scripts to a firm word
  limit, with no padding.
- **"Fill this step with AI" covers all of step 3**: it writes whatever the chosen
  assessment needs: the brief, guardrails, rubric, points, due date, or a whole quiz with
  its settings, instructions, feedback and every question type except plain text. A question
  that fails the quiz check is left out. Each part also has its own AI button, and
  Undo restores everything. Before, on a quiz it wrote a brief that wasn't on screen. The
  way of assessing, the hand-in switch and which learner data is used stay the tutor's.
- **Program Builder runs in order, for the assistant too**: the proposal is created only
  from the end of the curriculum step. The step bar opens it only once it exists. The AI
  assistant now knows which step you're on, suggests only what fits that step, and
  can't make a proposal before a curriculum has been reviewed: asked early, it builds the
  curriculum and stops there. A curriculum needs discovery notes or a topic: with neither,
  the assistant asks for them and the page says what's missing.
- **Program Builder documents can be fully reshaped**: on the curriculum and the
  proposal, every list line, module and pricing row can be added, removed and moved;
  clearing a line now removes its bullet. Section headings and labels can be reworded,
  sections removed and put back, and your own sections added. The PDF and Word files
  follow all of it, and leave out anything blank.
- **Program Builder is a three-step flow**, one step on screen at a time: Start (an
  existing course or a new discovery call), Curriculum, Proposal. Finished steps can be
  reopened from the step bar. Logos and colour can be changed on both Curriculum and
  Proposal, and the curriculum now shows them on screen as well as in its downloads.
  Going back to edit the curriculum updates the proposal and keeps its pricing and
  preview link. All your preview links moved behind a Preview links button.
- **Program Builder assistant**: on the Program Builder page the AI assistant is a
  separate flow, with its own conversation, instructions and actions. It only
  builds the employer program there and sends course work to the Tutor Workspace;
  elsewhere it builds courses and sends program requests to the Program Builder.
  Actions from the other side are refused even if asked for.
- **Program Builder** has its own place in the sidebar (Tutor Workspace →
  Program Builder → Check Assignments) instead of a tab inside the Tutor
  Workspace. "Open in My Courses" opens the blueprint course in the Tutor
  Workspace, and the AI assistant opens the new page when it builds a program.

## [1.2.0] — not yet published

Release candidate on `main`: the commit that sets version 1.2.0. **Database change:** adds two nullable columns,
`course_lessons.thumbnail_url` and `courses.modules` (in `scripts/migrate.js`;
Replit's Publish will show them as schema changes).

### Added
- **Modules** (tutors and learners): lesson "sections" become course modules,
  Coursera-style. Tutors add modules with a name and description, reorder,
  rename and remove them, put lessons in a module from the lesson list or the
  lesson form ("+ New module…"), move lessons up and down within a module, and
  add a lesson straight into a module. Learners see numbered modules with their
  descriptions, lesson counts and length on the course page and in the lesson
  sidebar. Existing sections carry over as modules automatically.
- **Program Builder document style**: the blueprint and proposal PDFs and Word
  files carry a logo (the platform's, set by a super admin, by default; or your
  own, or none) and a colour theme (six presets or a custom colour), remembered
  per account in the browser. Blueprint courses now get real modules with the
  curriculum's module descriptions.
- **Lesson thumbnails** (tutors): a lesson uses its YouTube video's thumbnail by
  default; tutors can upload their own picture (PNG or JPG, up to 5 MB) on the
  lesson's Details step, replace it, or go back to the YouTube one. It shows in the
  course's lesson list, the tutor's lesson list and the admin course editor, and
  works for reading and code lessons too.

### Fixed
- Program Builder documents: the title and module titles kept the app's teal
  whatever colour theme was chosen.

## [1.1.0] — 2026-10-28

Live on learning.requisor.io: commit `57611de` (tag `v1.1.0`). Changes since 1.0.0 are
`94c938c..8bc8bb7`. No database changes.

### Added
- **Assignments for this lesson** (learners): one card per lesson with a to-do
  summary (graded task: due date, points, handed in or not; optional practice),
  Due / Worth / Hand in facts, drag-and-drop upload, and a confirmation before
  replacing a file.
- **Submissions** (learners): "Still to hand in" lists graded assignments from
  lessons the learner has started or completed, marked in progress or completed;
  "Handed in" has All / Not checked yet / Graded / Needs attention tabs, a course
  filter and scores as points. The sidebar shows how many are due.
- **Check assignments** (tutors): progress summary (checked, need checking,
  handed in late, oldest waiting), Needs checking / Checked / All tabs, lesson and
  type filters, an oldest-first queue and Start checking.
- **Grader** (tutors): top bar with the learner, how many are left and previous /
  next; one-tap tags (Late, Missing, Excused) with a Late suggestion; a total card;
  Save and next.
- **Lesson wizard, assignment step** (tutors): None / One brief for all / A brief
  per learner; per-learner rules with tap-to-toggle tailoring; a switch for
  "Learners hand in a file for grading"; Hand-in and grading with an inline
  Rubric (criteria, points, running total) or One score.
- **My Courses** (tutors): hide courses to declutter the list, with Show hidden.

### Changed
- The AI assistant's panel, buttons, switches and text are larger; on phones the
  header and placeholder are trimmed to fit.
- A rubric's total is now the lesson's points; the separate pop-up rubric editor
  is replaced by the inline one.

### Fixed
- Assignment due dates showed, and could be saved back, a day early on servers
  ahead of UTC.
- The lesson wizard could load an out-of-date copy of a rubric from the browser
  cache.

## [1.0.0] — 2026-10-27

Live on learning.requisor.io: commit `94c938c`. The first versioned release; it
includes everything built before it. Highlights since the previous publish
(`868fc46..94c938c`):

### Added
- **Program Builder**: the first curriculum of a program is saved as a draft
  "Curriculum Blueprint" course (Open in My Courses, Update draft course), and the
  blueprint and the employer proposal download as PDF or Word.
- **Lesson wizard**: the AI note is drafted from the lesson's title and
  description and carries over to every step and to the recorder's script writer.

### Fixed
- Creating a course whose name matched an existing one failed with "Invalid
  course revision."
- Program Builder's "Open in My Courses" did nothing when its draft course had
  been deleted.
- Tutor workspace tabs could stay blank after switching.

[Unreleased]: https://github.com/vedang-raul/Requisor_Learning/compare/bcc5aed...main
[1.2.0]: https://github.com/vedang-raul/Requisor_Learning/compare/v1.1.0...bcc5aed
[1.1.0]: https://github.com/vedang-raul/Requisor_Learning/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/vedang-raul/Requisor_Learning/releases/tag/v1.0.0
