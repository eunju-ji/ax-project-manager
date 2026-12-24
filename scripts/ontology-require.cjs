"use strict";
// Development tools (Playwright, esbuild, TypeScript) come from the adjacent Ontology checkout.
const path = require("node:path");
const { createRequire } = require("node:module");

const ontology = path.resolve(
  process.env.ONTOLOGY_CHECKOUT || path.join(__dirname, "../../Ontology"),
);
const ontologyRequire = createRequire(path.join(ontology, "package.json"));

module.exports = { ontology, ontologyRequire };
