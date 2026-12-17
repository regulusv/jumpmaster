import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Observation } from "@jumpmaster/protocol";
import { fail, pass, type BenchTask, type JudgeResult } from "../types.ts";

/**
 * The 6 macOS-native tasks. They run on a real Mac through the Swift helper, in a scratch folder
 * the runner creates under ~/JumpmasterBench/<run>. "{workdir}" in an instruction is replaced with it.
 * These rows carry the machine and OS version on the leaderboard because they are not CI-reproducible.
 */

const DEFAULTS = { surface: "macos" as const, maxSteps: 40, timeoutMs: 8 * 60_000 };
/** Ways to reach an app (Dock, Spotlight, Finder windows), allowed in every macOS task. */
const LAUNCHERS = ["Finder", "Dock", "Spotlight"];
const scope = (...apps: string[]) => ({ scopeApps: [...apps, ...LAUNCHERS] });

async function read(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Plain text of a .txt or .rtf file. RTF control words are stripped well enough for short documents. */
export function plainText(raw: string): string {
  if (!raw.startsWith("{\\rtf")) return raw;
  return raw
    .replace(/\\'([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\{\\(?:fonttbl|colortbl|\*\\expandedcolortbl|info)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, "")
    .replace(/\\par[d]?\b ?/g, "\n")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/\r/g, "")
    .trim();
}

/** Text of Calculator's elements, digits only, e.g. "7,006,652" -> "7006652". */
export function calculatorReadouts(screen: Observation | undefined): string[] {
  return (screen?.elements ?? [])
    .filter((e) => (e.app ?? "").toLowerCase() === "calculator")
    .flatMap((e) => [e.label, e.value ?? ""])
    .map((t) => t.replace(/[\s,.\u00a0\u202f']/g, ""))
    .filter((t) => /^-?\d+$/.test(t));
}

export function calculatorJudge(screen: Observation | undefined, answer: string, want: string): JudgeResult {
  if (!screen?.elements?.length) return fail("could not read the screen after the run");
  const shown = calculatorReadouts(screen);
  if (!shown.includes(want)) return fail(`Calculator does not show ${want} (shows ${shown.slice(0, 3).join(", ") || "nothing readable"})`);
  const said = answer.replace(/[\s,.\u00a0\u202f']/g, "");
  return said.includes(want) ? pass() : fail(`answer was "${answer.slice(0, 80)}"`);
}

const lines = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export const MACOS_TASKS: BenchTask[] = [
  {
    ...DEFAULTS, id: "M01", ...scope("TextEdit"), slug: "textedit-write", category: "apps",
    instruction: "Open TextEdit, create a new document that says exactly \"Hello from Jumpmaster\", and save it as hello.txt in the folder {workdir}.",
    setup: async (w) => void (await mkdir(w, { recursive: true })),
    judge: async ({ workdir }) => {
      const names = await readdir(workdir!);
      const f = names.find((n) => /^hello\.(txt|rtf)$/i.test(n));
      if (!f) return fail(`no hello.txt in the folder (found: ${names.join(", ") || "nothing"})`);
      const text = plainText((await read(join(workdir!, f))) ?? "");
      return text.trim() === "Hello from Jumpmaster" ? pass() : fail(`file says "${text.slice(0, 80)}"`);
    },
  },
  {
    ...DEFAULTS, id: "M02", ...scope("Calculator"), slug: "calculator", category: "apps", maxSteps: 25,
    instruction: "Use the Calculator app to compute 1234 × 5678 and tell me the result.",
    // The result must be on Calculator's display after the run, not only in the answer: a model
    // that does the sum in its head and never touches the app fails.
    judge: ({ outcome, screen }) => calculatorJudge(screen, outcome.summary, "7006652"),
  },
  {
    ...DEFAULTS, id: "M03", ...scope(), slug: "finder-organize", category: "files",
    instruction: "In Finder, open the folder {workdir} and move all the image files (.png and .jpg) into a new folder named Images inside it.",
    setup: async (w) => {
      await mkdir(w, { recursive: true });
      for (const n of ["beach.png", "cat.jpg", "invoice.pdf", "notes.txt", "diagram.png", "budget.xlsx"]) await writeFile(join(w, n), `placeholder ${n}\n`);
    },
    judge: async ({ workdir }) => {
      const top = await readdir(workdir!);
      let inImages: string[] = [];
      try {
        inImages = await readdir(join(workdir!, "Images"));
      } catch {
        return fail("no Images folder");
      }
      const images = ["beach.png", "cat.jpg", "diagram.png"];
      const others = ["invoice.pdf", "notes.txt", "budget.xlsx"];
      if (!images.every((n) => inImages.includes(n))) return fail(`Images holds ${inImages.join(", ")}`);
      if (!others.every((n) => top.includes(n))) return fail("a non-image file was moved or deleted");
      return pass();
    },
  },
  {
    ...DEFAULTS, id: "M04", ...scope(), slug: "finder-rename", category: "files", maxSteps: 25,
    instruction: "In Finder, rename the file IMG_0042.jpg in {workdir} to beach-sunset.jpg.",
    setup: async (w) => {
      await mkdir(w, { recursive: true });
      for (const n of ["IMG_0041.jpg", "IMG_0042.jpg", "IMG_0043.jpg"]) await writeFile(join(w, n), `placeholder ${n}\n`);
    },
    judge: async ({ workdir }) => {
      const names = (await readdir(workdir!)).filter((n) => !n.startsWith("."));
      return names.includes("beach-sunset.jpg") && !names.includes("IMG_0042.jpg") && names.length === 3
        ? pass()
        : fail(`folder holds ${names.join(", ")}`);
    },
  },
  {
    ...DEFAULTS, id: "M05", ...scope("TextEdit"), slug: "textedit-edit", category: "apps",
    instruction: "Open {workdir}/todo.txt in TextEdit, add a line \"- book dentist\" at the end, and save the file.",
    setup: async (w) => {
      await mkdir(w, { recursive: true });
      await writeFile(join(w, "todo.txt"), "- buy milk\n- call mom\n- pay bills\n");
    },
    judge: async ({ workdir }) => {
      const t = plainText((await read(join(workdir!, "todo.txt"))) ?? "");
      const ls = lines(t);
      const want = ["- buy milk", "- call mom", "- pay bills", "- book dentist"];
      return JSON.stringify(ls) === JSON.stringify(want) ? pass() : fail(`todo.txt is ${JSON.stringify(ls)}`);
    },
  },
  {
    ...DEFAULTS, id: "M06", ...scope("TextEdit"), slug: "copy-line", category: "apps",
    instruction: "Copy the first line of {workdir}/quote.txt into a new plain-text file named copy.txt in the same folder. Use TextEdit.",
    setup: async (w) => {
      await mkdir(w, { recursive: true });
      await writeFile(join(w, "quote.txt"), "The best way out is always through.\n— Robert Frost\nA Servant to Servants (1914)\n");
    },
    judge: async ({ workdir }) => {
      const t = await read(join(workdir!, "copy.txt"));
      if (t === undefined) return fail("no copy.txt");
      const got = plainText(t).trim();
      return got === "The best way out is always through." ? pass() : fail(`copy.txt says "${got.slice(0, 80)}"`);
    },
  },
];
