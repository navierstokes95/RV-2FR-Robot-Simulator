/** Set by the build: true in the website, false in the local app. */
declare const __SITE__: boolean;
export const SITE: boolean = __SITE__;

/** Where the edited programs are kept has another name in each version. */
export const WORDS = SITE
  ? { save: 'Save', saved: 'saved to your account', where: 'your account', lines: 'Lines', toCopy: 'To account', copy: 'saved copy' }
  : { save: 'Save on PC', saved: 'saved on the PC', where: 'the PC', lines: 'PC lines', toCopy: 'To PC', copy: 'PC copy' };
