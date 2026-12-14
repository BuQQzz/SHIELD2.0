import path from "path";
import { app } from "electron";

/**
 * Get the path to an installed MCP server package
 */
export function serverPath(packageName: string): string {
  // In production, look in app's node_modules (packed: only some
  // native modules are unpacked)
  const appPath = app.isPackaged
    ? path.join(process.resourcesPath, "app.asar", "node_modules")
    : path.join(process.cwd(), "node_modules");

  // Path to server executable (typically dist/index.js or similar)
  return path.join(appPath, packageName, "dist", "index.js");
}
