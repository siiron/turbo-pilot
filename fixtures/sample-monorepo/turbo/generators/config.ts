import type { PlopTypes } from "@turbo/gen";

export default function generator(plop: PlopTypes.NodePlopAPI): void {
  plop.setGenerator("react-component", {
    description: "Adds a new react component",
    prompts: [
      { type: "input", name: "name", message: "What is the name of the component?" },
      { type: "list", name: "style", message: "Styling?", choices: ["css", "tailwind", "none"] },
      { type: "confirm", name: "withTest", message: "Add a test?", default: true },
    ],
    actions: [
      { type: "add", path: "packages/ui/src/{{kebabCase name}}.tsx", template: "export const {{pascalCase name}} = () => null;\n" },
    ],
  });
}
