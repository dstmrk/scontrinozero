/**
 * The repo merges in squash: the PR title becomes the subject of the commit
 * on main. It needs a conventional-commit prefix, like every commit there.
 *
 * Run: PR_TITLE="fix(ade): …" node scripts/check-pr-title.mjs
 */

const CONVENTIONAL =
  /^(?:feat|fix|docs|chore|refactor|test|perf|ci|build|style|revert)(?:\([a-z0-9/._-]+\))?!?: \S.*$/;

/**
 * @param {string} title
 * @returns {boolean}
 */
export function isConventionalTitle(title) {
  return CONVENTIONAL.test(title);
}

const isMain = process.argv[1]?.endsWith("check-pr-title.mjs") === true;
if (isMain) {
  const title = process.env.PR_TITLE ?? "";
  if (!isConventionalTitle(title)) {
    console.error(
      `❌ PR title "${title}" becomes the squash commit subject on main: use a conventional-commit prefix, e.g. "fix(ade): …".`,
    );
    process.exit(1);
  }
  console.log("✅ PR title is a conventional-commit subject.");
}
