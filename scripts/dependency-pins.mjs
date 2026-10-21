// Development preparation only; runtime packages keep their own BUILD identity.
export const dependencyPins=Object.freeze({
 node:'22.20.0',coreVersion:'8.1.3',
 officialRepository:'https://github.com/streetwriters/notesnook.git',
 officialCommit:'623ceb4b23e23db44bd1e8ab16fbe4a46f1ccfa7',
 patch:'patches/notesnook-sodium-cjs-interop.patch',
 patchSha256:'15b96242754ded595eb23f78f7fba2603b2ab3d80a061fa2e5fc6acd275bfe40',
 patchedFile:'packages/sodium/src/node.ts',
 patchedFileSha256:'ec83596d112c9d16dee929e6aa47f68e726b2902c27ec3d3d282f268d1949455'
});
