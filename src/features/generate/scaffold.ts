// Templates for "Create Custom Generator Config" (pure, no vscode import).

export interface ScaffoldFile {
  /** Path relative to the target package / repo root (forward slashes). */
  path: string;
  content: string;
}

/**
 * Files for a starter `turbo/generators/config.ts`.
 * @param isRoot      config at the repository root (paths are relative to the root then)
 * @param packageDirs package directories (relative to root) offered by the root generator
 * @param generatorName name of the sample generator (package configs get a unique name because
 *                      turbo cannot qualify generators of scoped packages as "workspace/name")
 */
export function generatorScaffold(isRoot: boolean, packageDirs: string[] = [], generatorName = 'module'): ScaffoldFile[] {
  const dirs = packageDirs.length ? packageDirs : ['packages/ui'];
  const targetPrompt = isRoot
    ? `      {
        type: "list",
        name: "package",
        message: "Which package should the module be added to?",
        choices: ${JSON.stringify(dirs)},
      },
`
    : '';
  const base = isRoot ? '{{ package }}/src' : 'src';
  const config = `import type { PlopTypes } from "@turbo/gen";

// Custom Turborepo generator — run it with "Turbo: Generate (UI)…" or \`turbo gen ${generatorName}\`.
// Docs: https://turborepo.com/docs/guides/generating-code
// Paths in actions are relative to ${isRoot ? 'the repository root' : 'this package'}; templateFile paths are
// relative to this file.

export default function generator(plop: PlopTypes.NodePlopAPI): void {
  plop.setHelper("eq", (a: unknown, b: unknown) => a === b);

  plop.setGenerator("${generatorName}", {
    description: "Adds a new TypeScript module${isRoot ? ' to a package' : ''}",
    prompts: [
${targetPrompt}      {
        type: "input",
        name: "name",
        message: "What is the name of the module?",
        validate: (input: string) => {
          if (!input) return "A name is required";
          if (input.includes(".")) return "The name cannot include an extension";
          return true;
        },
      },
      {
        type: "list",
        name: "kind",
        message: "What kind of module is it?",
        choices: [
          { name: "Function", value: "function" },
          { name: "Constant", value: "const" },
        ],
      },
      {
        type: "confirm",
        name: "withTest",
        message: "Add a test file?",
        default: true,
      },
    ],
    actions: (answers) => {
      const actions: PlopTypes.ActionType[] = [
        {
          type: "add",
          path: "${base}/{{ kebabCase name }}.ts",
          templateFile: "templates/module.hbs",
        },
      ];
      if (answers?.withTest) {
        actions.push({
          type: "add",
          path: "${base}/{{ kebabCase name }}.test.ts",
          templateFile: "templates/module.test.hbs",
        });
      }
      return actions;
    },
  });
}
`;
  const moduleTpl = `{{#if (eq kind "function")}}
export function {{ camelCase name }}(): string {
  return "{{ name }}";
}
{{else}}
export const {{ constantCase name }} = "{{ name }}";
{{/if}}
`;
  const testTpl = `import { describe, expect, it } from "vitest";
{{#if (eq kind "function")}}
import { {{ camelCase name }} } from "./{{ kebabCase name }}";

describe("{{ camelCase name }}", () => {
  it("works", () => {
    expect({{ camelCase name }}()).toBe("{{ name }}");
  });
});
{{else}}
import { {{ constantCase name }} } from "./{{ kebabCase name }}";

describe("{{ constantCase name }}", () => {
  it("is defined", () => {
    expect({{ constantCase name }}).toBe("{{ name }}");
  });
});
{{/if}}
`;
  return [
    { path: 'turbo/generators/config.ts', content: config },
    { path: 'turbo/generators/templates/module.hbs', content: moduleTpl },
    { path: 'turbo/generators/templates/module.test.hbs', content: testTpl },
  ];
}

