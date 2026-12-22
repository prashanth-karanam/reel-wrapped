/** App identity shared by the web UI, the Android shell and the update popup. */

export const APP_NAME = 'InstaOne';
export const APP_VERSION_NAME = '2.8.11';
export const APP_VERSION_CODE = 26;

/** Community invite shown in the app header and welcome screen. */
export const DISCORD_URL = 'https://discord.gg/ZtuZnmYm';

/** Maintainer and project links used for support and documentation. */
export const GITHUB_URL = 'https://github.com/prashanth-karanam';
export const GITHUB_REPO_URL = 'https://github.com/prashanth-karanam/instaone-web';
export const APP_REPO_URL = 'https://github.com/prashanth-karanam/reel-wrapped';
export const APP_RELEASES_URL = 'https://github.com/prashanth-karanam/reel-wrapped/releases';
export const CLI_URL = 'https://github.com/prashanth-karanam/instagram-reel-counter';

/**
 * Single editable update file on GitHub. Updated automatically on every push
 * to main by GitHub Actions, so every build pops up an update with a direct
 * APK download link.
 */
export const UPDATE_URL =
  'https://raw.githubusercontent.com/prashanth-karanam/reel-wrapped/main/update.json';
