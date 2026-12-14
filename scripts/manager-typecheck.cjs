"use strict";
const fs = require("node:fs");
const path = require("node:path");
const project = path.resolve(__dirname, "..");
const ontology = path.resolve(
  process.env.ONTOLOGY_CHECKOUT || path.join(project, "../Ontology"),
);
const source = path.join(project, "os-integration/local/source");
const ts = require(path.join(ontology, "node_modules/typescript"));
const configPath = path.join(ontology, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error("Ontology tsconfig를 읽을 수 없습니다");
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ontology);
const options = {
  ...parsed.options,
  noEmit: true,
  incremental: false,
  typeRoots: [
    path.join(ontology, "node_modules/@types"),
    path.join(ontology, "node_modules"),
  ],
  paths: {
    ...parsed.options.paths,
    "@/lib/ax-manager/*": [path.join(source, "src/lib/ax-manager/*")],
    "@/apps/ax-project-manager": [
      path.join(source, "src/apps/ax-project-manager/index.tsx"),
    ],
    "@/apps/ax-project-manager/*": [
      path.join(source, "src/apps/ax-project-manager/*"),
    ],
  },
};
const files = [];
function visit(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) visit(file);
    else if (/\.tsx?$/.test(file)) files.push(file);
  }
}
visit(source);
const host = ts.createCompilerHost(options);
const cache = ts.createModuleResolutionCache(ontology, (file) => file, options);
host.resolveModuleNames = (names, containingFile) =>
  names.map((name) => {
    const direct = ts.resolveModuleName(
      name,
      containingFile,
      options,
      host,
      cache,
    ).resolvedModule;
    if (direct) return direct;
    const equivalent = containingFile.startsWith(source + path.sep)
      ? path.join(ontology, path.relative(source, containingFile))
      : path.join(ontology, "src/index.ts");
    return ts.resolveModuleName(name, equivalent, options, host, cache)
      .resolvedModule;
  });
const program = ts.createProgram(files, options, host);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  console.error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => project,
      getNewLine: () => "\n",
    }),
  );
  process.exitCode = 1;
} else
  console.log(
    "OS 연동 개발 원본 TypeScript 검사 통과",
    files.length,
    "개 파일",
  );
