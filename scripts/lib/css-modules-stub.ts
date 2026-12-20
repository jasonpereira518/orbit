/**
 * Lets a smoke render a component that imports a CSS module. Outside Next's bundler, Node
 * tries to run the `.css` file as JavaScript. Import this before the component: every class
 * name then comes back as its own key.
 */
import Module from "node:module";

(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions[".css"] = (m) => {
  m.exports = new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : key) });
};
