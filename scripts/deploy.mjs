import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const defaultVault = path.join(
	os.homedir(),
	"Library",
	"Mobile Documents",
	"iCloud~md~obsidian",
	"Documents",
	"Engineering Work library"
);

const vaultPath = process.env.OBSIDIAN_VAULT || defaultVault;
const manifestPath = path.join(projectRoot, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const pluginId = manifest.id;
if (pluginId !== "more-arrows-studio") throw new Error("Refusing deploy: unexpected plugin ID");
const targetDir = path.join(vaultPath, ".obsidian", "plugins", pluginId);

if (!fs.existsSync(vaultPath)) {
	console.error(`Vault directory not found: ${vaultPath}`);
	console.error("Set OBSIDIAN_VAULT=/path/to/vault to override the target vault.");
	process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });

const files = ["main.js", "manifest.json", "styles.css"];
for (const file of files) {
	const src = path.join(projectRoot, file);
	const dest = path.join(targetDir, file);
	if (!fs.existsSync(src)) {
		console.error(`Missing build artifact: ${src}`);
		process.exit(1);
	}
	fs.copyFileSync(src, dest);
	const sizeKb = (fs.statSync(dest).size / 1024).toFixed(1);
	console.log(`Copied ${file} (${sizeKb} KB) -> ${dest}`);
}

console.log(`Deploy complete (${pluginId} v${manifest.version}) -> ${targetDir}`);
