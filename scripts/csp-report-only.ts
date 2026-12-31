import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const BUILD_DIRECTORY = path.resolve(process.argv[2] ?? "build");
const CSP_META =
  /<meta\b(?=[^>]*\bhttp-equiv=["']content-security-policy["'])[^>]*>/giu;

async function findHtmlFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return findHtmlFiles(fullPath);
      return entry.isFile() && entry.name.endsWith(".html") ? [fullPath] : [];
    }),
  );
  return files.flat();
}

function getCspMetaPolicies(html: string): string[] {
  const policies: string[] = [];
  for (const match of html.matchAll(CSP_META)) {
    const tag = match[0];
    const content = /\bcontent="([^"]*)"/iu.exec(tag)?.[1];
    if (!content)
      throw new Error("Found a CSP meta tag without a content attribute");
    policies.push(content);
  }
  return policies;
}

function mergePolicies(policies: string[], reportUri: string): string {
  const directives = new Map<string, string[]>();
  for (const policy of policies) {
    for (const rawDirective of policy.split(";")) {
      const [name, ...sources] = rawDirective
        .trim()
        .split(/\s+/u)
        .filter(Boolean);
      if (!name) continue;
      const key = name.toLowerCase();
      const values = directives.get(key) ?? [];
      for (const source of sources) {
        if (!values.includes(source)) values.push(source);
      }
      directives.set(key, values);
    }
  }

  if (!directives.size)
    throw new Error("No CSP directives were found in the generated HTML");
  directives.set("report-uri", [reportUri]);

  for (const [name, sources] of directives) {
    if (sources.includes("'none'") && sources.length > 1) {
      throw new Error(`Cannot merge conflicting '${name}' directives`);
    }
  }

  return [...directives]
    .map(
      ([name, sources]) =>
        `${name}${sources.length ? ` ${sources.join(" ")}` : ""}`,
    )
    .join("; ");
}

function getReportUri(): string {
  const gateway = new URL(
    process.env.VITE_GATEWAY_URL ??
      "https://kovert-gateway-staging.sajudinmaruf.workers.dev",
  );
  if (
    gateway.protocol !== "https:" ||
    !gateway.hostname.startsWith("kovert-gateway-staging.") ||
    gateway.username ||
    gateway.password
  ) {
    throw new Error("Report-Only builds must target the HTTPS staging gateway");
  }
  return new URL("/csp-report", gateway).href;
}

async function main(): Promise<void> {
  const htmlFiles = await findHtmlFiles(BUILD_DIRECTORY);
  if (!htmlFiles.length)
    throw new Error(`No HTML files found in ${BUILD_DIRECTORY}`);

  const htmlEntries = await Promise.all(
    htmlFiles.map(async (file) => ({
      file,
      html: await readFile(file, "utf8"),
    })),
  );
  const policies = htmlEntries.flatMap(({ html }) => getCspMetaPolicies(html));
  if (!policies.length)
    throw new Error("No SvelteKit CSP meta policies were found in the build");

  const headersFile = path.join(BUILD_DIRECTORY, "_headers");
  const currentHeaders = await readFile(headersFile, "utf8");
  const staticPolicies = currentHeaders
    .split(/\r?\n/u)
    .map((line) => /^\s*Content-Security-Policy:\s*(.+?)\s*$/iu.exec(line)?.[1])
    .filter((value): value is string => Boolean(value));
  if (!staticPolicies.length)
    throw new Error("No enforced CSP header was found in build/_headers");

  const policy = mergePolicies(
    [...policies, ...staticPolicies],
    getReportUri(),
  );
  const reportOnlyLine = `  Content-Security-Policy-Report-Only: ${policy}`;
  if (reportOnlyLine.length > 2000)
    throw new Error(
      "CSP Report-Only header exceeds the Cloudflare Pages line limit",
    );

  for (const { file, html } of htmlEntries) {
    const reportOnlyHtml = html.replace(CSP_META, "");
    if (/http-equiv=["']content-security-policy["']/iu.test(reportOnlyHtml)) {
      throw new Error(
        `Enforced CSP meta remains in ${path.relative(BUILD_DIRECTORY, file)}`,
      );
    }
    await writeFile(file, reportOnlyHtml);
  }

  const preservedHeaders = currentHeaders
    .split(/\r?\n/u)
    .filter((line) => !/^\s*Content-Security-Policy:\s*/iu.test(line))
    .join("\n")
    .trimEnd();
  await writeFile(
    headersFile,
    `${preservedHeaders}\n\n/*\n${reportOnlyLine}\n`,
  );

  const finalHeaders = await readFile(headersFile, "utf8");
  if (/^\s*Content-Security-Policy:/imu.test(finalHeaders)) {
    throw new Error("An enforced CSP header remains in build/_headers");
  }
  if (!/^\s*Content-Security-Policy-Report-Only:/imu.test(finalHeaders)) {
    throw new Error("CSP Report-Only header is missing from build/_headers");
  }

  console.log(
    `Prepared CSP Report-Only for ${htmlFiles.length} HTML files; merged ${policies.length + staticPolicies.length} page policies.`,
  );
}

await main();
