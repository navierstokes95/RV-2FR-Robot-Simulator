/** Set by the build: true in the website, false on the robot PC. */
declare const __SITE__: boolean;
export const SITE: boolean = __SITE__;

/** Where the edited programs are kept has another name in each version. */
export const WORDS = SITE
  ? { save: 'Save', saved: 'saved to your account', where: 'your account', lines: 'Lines', toCopy: 'To account', copy: 'saved copy' }
  : { save: 'Save', saved: 'saved for this robot', where: "this robot's folder", lines: 'Lines', toCopy: 'To folder', copy: 'saved copy' };
