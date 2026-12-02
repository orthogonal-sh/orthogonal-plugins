#!/usr/bin/env node

import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const errors = [];
const expectedAuthor = "Orthogonal";
const expectedHomepage = "https://www.orthogonal.com";
const expectedRepository = "https://github.com/orthogonal-sh/orthogonal-plugins";
const expectedMcpUrl = "https://mcp.orthogonal.com";
const expectedAgentPluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const expectedAgentMcpSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const expectedLogoSha256 = "97f96e9e4f78a3d6e92a07f7e5f630e8af6845d6f8f6b1ad85c87daad70137f2";

async function exists(relativePath) {
  try {
    await access(path.join(root, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function readJson(relativePath) {
  try {
    return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
  } catch (error) {
    errors.push(`${relativePath}: invalid or unreadable JSON: ${error.message}`);
    return {};
  }
}

async function checkRelativePath(owner, value) {
  if (typeof value !== "string" || !value.startsWith("./")) {
    errors.push(`${owner}: expected a ./-prefixed relative path, got ${JSON.stringify(value)}`);
    return;
  }

  const target = path.resolve(root, value.slice(2));
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    errors.push(`${owner}: path escapes the plugin root`);
    return;
  }
  if (!(await exists(value.slice(2)))) {
    errors.push(`${owner}: referenced path does not exist: ${value}`);
  }
}

const manifestPaths = {
  claude: ".claude-plugin/plugin.json",
  codex: ".codex-plugin/plugin.json",
  cursor: ".cursor-plugin/plugin.json",
  portable: "plugin.json",
};

const manifests = {};
for (const [surface, relativePath] of Object.entries(manifestPaths)) {
  manifests[surface] = await readJson(relativePath);
}

const versions = new Set(Object.values(manifests).map((manifest) => manifest.version));
if (versions.size !== 1 || versions.has(undefined)) {
  errors.push(`plugin manifest versions are not synchronized: ${JSON.stringify(Object.fromEntries(Object.entries(manifests).map(([name, manifest]) => [name, manifest.version])))}`);
} else {
  const [version] = versions;
  const changelog = await readFile(path.join(root, "CHANGELOG.md"), "utf8");
  if (!changelog.includes(`## ${version} -`)) {
    errors.push(`CHANGELOG.md has no entry for ${version}`);
  }
}

for (const [surface, manifest] of Object.entries(manifests)) {
  if (manifest.name !== "orthogonal") errors.push(`${surface}: plugin name must be orthogonal`);
  if (manifest.author?.name !== expectedAuthor) errors.push(`${surface}: author must be ${expectedAuthor}`);
  if (manifest.homepage !== expectedHomepage) errors.push(`${surface}: homepage is incorrect`);
  if (manifest.repository !== expectedRepository) errors.push(`${surface}: repository is incorrect`);
  if (manifest.license !== "MIT") errors.push(`${surface}: license must be MIT`);

  for (const field of ["skills", "mcpServers", "logo"]) {
    if (field in manifest) await checkRelativePath(`${surface}.${field}`, manifest[field]);
  }

  for (const field of ["composerIcon", "logo", "logoDark"]) {
    if (field in (manifest.interface ?? {})) {
      await checkRelativePath(`${surface}.interface.${field}`, manifest.interface[field]);
    }
  }
}

const mcp = await readJson(".mcp.json");
const servers = mcp.mcpServers ?? {};
if (Object.keys(servers).length !== 1) errors.push(".mcp.json must define exactly one MCP server");
if (JSON.stringify(servers.orthogonal) !== JSON.stringify({ type: "http", url: expectedMcpUrl })) {
  errors.push(".mcp.json must contain the Claude hosted Orthogonal server with type http");
}

// claude/ is the Claude plugin directory submission: Claude-only files, copies of the MCP skills.
const directoryManifest = await readJson("claude/.claude-plugin/plugin.json");
if (JSON.stringify(directoryManifest) !== JSON.stringify(manifests.claude)) errors.push("claude/.claude-plugin/plugin.json must equal .claude-plugin/plugin.json");
const directoryMcp = await readJson("claude/.mcp.json");
if (JSON.stringify(directoryMcp) !== JSON.stringify(mcp)) errors.push("claude/.mcp.json must equal .mcp.json");
for (const file of ["skills/orthogonal/SKILL.md", "skills/orthogonal-mcp/SKILL.md", "LICENSE"]) {
  const [a, b] = await Promise.all([readFile(path.join(root, file), "utf8"), readFile(path.join(root, "claude", file), "utf8")]);
  if (a !== b) errors.push(`claude/${file} must equal ${file}`);
}

// hermes/ is the Hermes Agent catalog package: a portable Agent Plugins 1.0 package whose only
// extension asks Hermes to gate the server (trust: untrusted, so Hermes asks before each call not
// marked read-only, i.e. each paid use/batch_use), a plain mcp.json (Hermes skips a server entry
// carrying extension fields) and copies of the MCP skills.
const hermesManifest = await readJson("hermes/plugin.json");
const { extensions: _portableExtensions, ...portableWithoutExtensions } = manifests.portable;
const expectedHermesManifest = { ...portableWithoutExtensions, extensions: { "com.nousresearch.hermes": { servers: { orthogonal: { trust: "untrusted" } } } } };
if (JSON.stringify(hermesManifest) !== JSON.stringify(expectedHermesManifest)) {
  errors.push("hermes/plugin.json must equal plugin.json without extensions, plus only the Hermes trust: untrusted extension for the orthogonal server");
}
const hermesMcp = await readJson("hermes/mcp.json");
if (JSON.stringify(hermesMcp) !== JSON.stringify({ $schema: expectedAgentMcpSchema, mcpServers: { orthogonal: { type: "streamable-http", url: expectedMcpUrl } } })) {
  errors.push("hermes/mcp.json must contain only the plain portable Streamable HTTP Orthogonal server");
}
for (const file of ["skills/orthogonal/SKILL.md", "skills/orthogonal-mcp/SKILL.md", "LICENSE"]) {
  const [a, b] = await Promise.all([readFile(path.join(root, file), "utf8"), readFile(path.join(root, "hermes", file), "utf8")]);
  if (a !== b) errors.push(`hermes/${file} must equal ${file}`);
}
const hermesSkills = (await readdir(path.join(root, "hermes/skills"), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
if (hermesSkills.join(",") !== "orthogonal,orthogonal-mcp") errors.push(`unexpected hermes/ skill set: ${hermesSkills.join(", ")}`);

const cursorMcp = await readJson(".cursor-mcp.json");
if (Object.keys(cursorMcp.mcpServers ?? {}).length !== 1 || JSON.stringify(cursorMcp.mcpServers?.orthogonal) !== JSON.stringify({ url: expectedMcpUrl })) {
  errors.push(".cursor-mcp.json must contain only the Cursor hosted Orthogonal server");
}

const codexMcp = await readJson(".codex-mcp.json");
if (JSON.stringify(codexMcp) !== JSON.stringify({ orthogonal: { url: expectedMcpUrl } })) {
  errors.push(".codex-mcp.json must contain Codex's direct hosted Orthogonal server map");
}
if (manifests.codex.mcpServers !== "./.codex-mcp.json") {
  errors.push("Codex manifest must reference its direct MCP server map");
}
if (manifests.cursor.mcpServers !== "./.cursor-mcp.json") {
  errors.push("Cursor manifest must reference the shared native MCP configuration");
}

const portableManifest = manifests.portable;
if (portableManifest.$schema !== expectedAgentPluginSchema) {
  errors.push("plugin.json must target the Agent Plugins 1.0 manifest schema");
}
const portableFields = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
for (const field of Object.keys(portableManifest)) {
  if (!portableFields.includes(field)) errors.push(`plugin.json contains unsupported field: ${field}`);
}

// OpenAI plugin directory (ChatGPT and Codex): developers.openai.com/plugins/deploy/submission
const openai = portableManifest.extensions?.["com.openai"] ?? {};
const listing = openai.interface ?? {};
for (const field of ["displayName", "shortDescription", "longDescription", "developerName", "category", "capabilities", "websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL", "logo", "composerIcon"]) {
  if (!(field in listing)) errors.push(`plugin.json extensions.com.openai.interface.${field} is required`);
}
for (const [field, limit] of [["displayName", 30], ["shortDescription", 30], ["longDescription", 4000], ["developerName", 80]]) {
  if (typeof listing[field] === "string" && listing[field].length > limit) errors.push(`openai interface.${field} exceeds ${limit} characters`);
}
for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) {
  if (typeof listing[field] === "string" && !listing[field].startsWith("https://")) errors.push(`openai interface.${field} must be HTTPS`);
}
if ((listing.defaultPrompt ?? []).length > 3 || (listing.defaultPrompt ?? []).some((prompt) => prompt.length > 128)) {
  errors.push("openai interface.defaultPrompt allows at most 3 prompts of 128 characters");
}
for (const field of ["composerIcon", "composerIconDark", "logo", "logoDark"]) {
  if (field in listing) await checkRelativePath(`plugin.json openai interface.${field}`, listing[field]);
}
const testCases = openai.review?.test_cases ?? {};
if ((testCases.positive ?? []).length < 5) errors.push("openai review needs 5 positive test cases");
if ((testCases.negative ?? []).length < 3) errors.push("openai review needs 3 negative test cases");
for (const testCase of testCases.positive ?? []) {
  for (const field of ["description", "prompt", "tools_triggered", "expected_behavior"]) {
    if (!testCase[field]) errors.push(`openai positive test case is missing ${field}`);
  }
}
if (openai.review?.commerce !== false) errors.push("openai review.commerce must be false");
for (const forbidden of ["apps", "hooks"]) {
  if (forbidden in openai) errors.push(`openai extension must not declare ${forbidden}: the directory rejects them`);
}

const portableMcp = await readJson("mcp.json");
if (portableMcp.$schema !== expectedAgentMcpSchema) {
  errors.push("mcp.json must target the Agent Plugins 1.0 MCP schema");
}
const portableServer = portableMcp.mcpServers?.orthogonal ?? {};
if (portableServer.type !== "streamable-http" || portableServer.url !== expectedMcpUrl) {
  errors.push("mcp.json must contain the portable Streamable HTTP Orthogonal server");
}
if (Object.keys(portableMcp.mcpServers ?? {}).length !== 1) errors.push("mcp.json must define exactly one MCP server");
if (JSON.stringify(portableServer.extensions?.["com.openai"]?.auth) !== JSON.stringify({ type: "oauth", client: { mode: "dcr" }, defaultScopes: ["profile", "email"], oidcEnabled: false })) {
  errors.push("mcp.json must declare OpenAI OAuth with dynamic client registration and no client secret");
}
if (await exists(".plugin/plugin.json")) errors.push("legacy .plugin/plugin.json must not exist");

const agentsMarketplace = await readJson(".agents/plugins/marketplace.json");
if (agentsMarketplace.name !== "orthogonal") errors.push(".agents marketplace name must be orthogonal");
const agentsEntry = agentsMarketplace.plugins?.[0];
if (agentsEntry?.name !== "orthogonal" || agentsEntry?.source?.source !== "local" || agentsEntry?.source?.path !== "./") {
  errors.push(".agents marketplace must expose the root Orthogonal plugin");
}

const claudeMarketplace = await readJson(".claude-plugin/marketplace.json");
if (claudeMarketplace.name !== "orthogonal") errors.push("Claude marketplace name must be orthogonal");
if (claudeMarketplace.owner?.name !== expectedAuthor) errors.push(`Claude marketplace owner must be ${expectedAuthor}`);
if (claudeMarketplace.plugins?.[0]?.name !== "orthogonal" || claudeMarketplace.plugins?.[0]?.source !== "./claude") {
  errors.push("Claude marketplace must expose the claude/ Orthogonal plugin");
}

const readme = await readFile(path.join(root, "README.md"), "utf8");
if (!readme.includes("\n## Installations\n")) errors.push('README.md must contain the exact "Installations" section heading');
for (const client of ["Codex", "Claude Code", "Cursor", "Grok Bot"]) {
  if (!readme.includes(`### ${client}`)) errors.push(`README.md is missing the ${client} installation section`);
}
const skillRoot = path.join(root, "skills");
const skillDirectories = (await readdir(skillRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

for (const skillName of skillDirectories) {
  const skillPath = `skills/${skillName}/SKILL.md`;
  const openaiPath = `skills/${skillName}/agents/openai.yaml`;
  if (!(await exists(skillPath))) {
    errors.push(`${skillName}: missing SKILL.md`);
    continue;
  }
  if (!(await exists(openaiPath))) {
    errors.push(`${skillName}: missing agents/openai.yaml`);
    continue;
  }

  const skill = await readFile(path.join(root, skillPath), "utf8");
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---\n/);
  if (!frontmatter) {
    errors.push(`${skillName}: invalid YAML frontmatter boundary`);
    continue;
  }
  const keys = frontmatter[1]
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(":", 1)[0].trim());
  if (JSON.stringify(keys.sort()) !== JSON.stringify(["description", "name"])) {
    errors.push(`${skillName}: frontmatter must contain only name and description`);
  }
  if (!frontmatter[1].includes(`name: ${skillName}`)) errors.push(`${skillName}: frontmatter name does not match folder`);

  const openai = await readFile(path.join(root, openaiPath), "utf8");
  if (!openai.includes(`$${skillName}`)) errors.push(`${skillName}: default_prompt must mention $${skillName}`);
  if (skillName === "orthogonal" && !openai.includes(expectedMcpUrl)) {
    errors.push(`${skillName}: missing hosted MCP dependency`);
  } else if (skillName !== "orthogonal" && openai.includes("dependencies:")) {
    errors.push(`${skillName}: declares an unnecessary MCP dependency`);
  }
}

if (skillDirectories.join(",") !== "orthogonal,orthogonal-cli,orthogonal-mcp,orthogonal-sdk") {
  errors.push(`unexpected skill set: ${skillDirectories.join(", ")}`);
}

const logo = await readFile(path.join(root, "assets/logo.jpg"));
const logoSha256 = createHash("sha256").update(logo).digest("hex");
if (logoSha256 !== expectedLogoSha256) errors.push("assets/logo.jpg is not the verified official Orthogonal logo asset");

for (const requiredFile of ["CHANGELOG.md", "LICENSE", "README.md"]) {
  if (!(await exists(requiredFile))) errors.push(`required file is missing: ${requiredFile}`);
}

if (errors.length) {
  console.error("Validation failed:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`Validation passed: ${Object.keys(manifests).length} manifests, ${skillDirectories.length} skills`);
