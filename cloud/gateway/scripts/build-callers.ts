/** The cloud job builds ids and brand. Emit the remaining runtime exports used by the Bun gateway. */
for (const dir of ['packages/util/error', 'hua/packages/foundation/contracts', 'hua/packages/provider-callers/provider-callers']) {
  const lib = new URL(`../../../${dir}/lib/`, import.meta.url).pathname
  await Bun.$`bun build ${lib}types/index.js --outfile ${lib}index.js --target=node --packages=external`
}
