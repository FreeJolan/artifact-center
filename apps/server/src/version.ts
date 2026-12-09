import pkg from '../../../package.json' with { type: 'json' };

/** The released version of Artifact Center (kept in the root package.json by release-please). */
export const VERSION: string = process.env.ARTIFACT_CENTER_VERSION || pkg.version;
