declare const __APP_VERSION__: string | undefined;

/** The version this build was made from (package.json), or 0.0.0 where the build did not define one (tests). */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
