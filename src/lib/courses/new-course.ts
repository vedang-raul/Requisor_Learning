// What the New category / course forms, the tutor's and the admin's, make from a course title: the
// new course's web address (its slug) and its first tag. Both forms share these, so a course made
// from either one passes the same course check (validateCourse in course-catalog.ts) for any title
// the forms accept, up to 160 characters.

/** The longest web address the course check accepts. */
const MAX_SLUG_LENGTH = 80;
/** The longest tag the course check accepts. */
const MAX_TAG_LENGTH = 50;

/** The course's web address from its title: lower case, each run of other characters one dash, at most 80 characters, no dash at either end. */
export function courseSlugFromTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, MAX_SLUG_LENGTH).replace(/-$/, "");
}

/** The course's first tag: the first 50 characters of its title, as the course check counts them, with no space at either end. */
export function courseTagFromTitle(title: string): string {
  const cut = title.trim().slice(0, MAX_TAG_LENGTH);
  // A character stored as a pair (an emoji, say) whose first half ends the cut is left out whole.
  const last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).trimEnd();
}

/** The address the store tries for a new course on its nth attempt: the slug itself first, then the slug cut to 74 characters with -2, -3 and so on, never with two dashes where it is cut. */
export function courseSlugAttempt(base: string, attempt: number): string {
  return attempt === 1 ? base : `${base.slice(0, 74).replace(/-$/, "")}-${attempt}`;
}
