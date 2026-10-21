import path from 'node:path';
// Limit exclusions to official built test artifacts. Never infer that an
// arbitrary dependency's test-named directory is unused by its public API.
export function officialRuntimeArtifact(relative){
 const parts=relative.split(path.sep);
 return !parts.includes('__tests__')&&!/\.(?:test|spec)\.[cm]?js(?:\.map)?$/.test(parts.at(-1)||'');
}
