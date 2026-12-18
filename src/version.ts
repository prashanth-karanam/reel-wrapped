/** App identity shared by the web UI, the Android shell and the update popup. */

export const APP_NAME = 'InstaOne';
export const APP_VERSION_NAME = '2.8';
export const APP_VERSION_CODE = 4;

/** Community invite shown in the app header and welcome screen. */
export const DISCORD_URL = 'https://discord.gg/ZtuZnmYm';

/** Maintainer and project links used for support and documentation. */
export const GITHUB_URL = 'https://github.com/prashanth-karanam';
export const GITHUB_REPO_URL = 'https://github.com/prashanth-karanam/instaone-web';
export const APP_REPO_URL = 'https://github.com/LoKL360/reel-wrapped';
export const APP_RELEASES_URL = 'https://github.com/LoKL360/reel-wrapped/releases';
export const CLI_URL = 'https://github.com/prashanth-karanam/instagram-reel-counter';

/**
 * Single editable update file on GitHub. Change versionCode / versionName /
 * apkUrl in LoKL360/app-updates/reel-wrapped.json and every installed app
 * and the static site show the update popup on the next check.
 */
export const UPDATE_URL =
  'https://raw.githubusercontent.com/LoKL360/app-updates/main/reel-wrapped.json';
