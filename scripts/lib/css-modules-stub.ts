/**
 * Lets a smoke render a component that imports a CSS module. Outside Next's bundler, Node
 * tries to run the `.css` file as JavaScript. Import this before the component: every class
 * name then comes back as its own key. An imported picture gets the same treatment, and comes
 * back in the shape Next gives it.
 */
import Module from "node:module";

type Loaders = Record<string, (m: { exports: unknown }, file: string) => void>;
const loaders = (Module as unknown as { _extensions: Loaders })._extensions;

loaders[".css"] = (m) => {
  m.exports = new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : key) });
};
loaders[".webp"] = (m, file) => {
  m.exports = { src: file, width: 1, height: 1 };
};
