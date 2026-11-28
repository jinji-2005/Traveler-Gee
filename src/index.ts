#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createTravelSession, type TravelSession } from "./agent/session.js";
import { ConfigError } from "./config.js";

const HELP = `用法：
  npm run chat                 进入交互模式
  npm run ask -- "你的问题"     单次问答
  npm run check:amap           检查高德 Key 与各接口连通性
  npm run typecheck            类型检查

交互模式命令：
  /help   显示帮助
  /new    开启新会话（清空上下文）
  /exit   退出`;

function attachPrinter(session: AgentSession): () => void {
  return session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      stdout.write(event.assistantMessageEvent.delta);
      return;
    }
    if (event.type === "tool_execution_start") {
      stdout.write(`\n[工具] ${event.toolName} ${JSON.stringify(event.args)}\n`);
      return;
    }
    if (event.type === "tool_execution_end") {
      const status = event.isError ? "失败" : "完成";
      stdout.write(`[工具] ${event.toolName} ${status}（${event.durationMs ?? 0} ms）\n\n`);
    }
  });
}

async function runPrompt(session: TravelSession, prompt: string): Promise<void> {
  try {
    const result = await session.prompt(prompt);
    // 越界问题没有走模型，回复是固定的边界话术
    stdout.write(result.refused ? `${result.refused}\n` : "\n");
  } catch (error) {
    stdout.write(`\n[错误] ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

async function startSession(options: { persistSession: boolean }): Promise<TravelSession> {
  const travel = await createTravelSession({ persistSession: options.persistSession });
  const model = travel.session.model;
  const modelLabel = model ? `${model.provider}/${model.id}` : "未配置";
  stdout.write(`奇迹行者已就绪 | 模型：${modelLabel} | 工具：${travel.tools.length} 个\n`);
  return travel;
}

async function runRepl(persistSession: boolean): Promise<void> {
  let travel = await startSession({ persistSession });
  let unsubscribe = attachPrinter(travel.session);

  const rl = createInterface({ input: stdin, output: stdout });
  rl.on("SIGINT", () => {
    rl.close();
  });

  try {
    for (;;) {
      let input: string;
      try {
        input = (await rl.question("\n你 > ")).trim();
      } catch {
        break; // Ctrl+C / Ctrl+D
      }
      if (!input) continue;

      if (["/exit", "/quit", "exit", "quit"].includes(input)) break;
      if (input === "/help") {
        stdout.write(`${HELP}\n`);
        continue;
      }
      if (input === "/new") {
        unsubscribe();
        travel.dispose();
        travel = await startSession({ persistSession });
        unsubscribe = attachPrinter(travel.session);
        stdout.write("已开启新会话。\n");
        continue;
      }

      await runPrompt(travel, input);
    }
  } finally {
    rl.close();
    unsubscribe();
    travel.dispose();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const persistSession = argv.includes("--persist");
  const askIndex = argv.indexOf("--ask");
  const oneShot = askIndex >= 0;

  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(`${HELP}\n`);
    return;
  }

  if (oneShot) {
    const prompt = argv
      .filter((_, index) => index !== askIndex)
      .filter((arg) => arg !== "--persist")
      .join(" ")
      .trim();
    const text = prompt || (await readStdin()).trim();
    if (!text) {
      stdout.write("缺少问题内容。示例：npm run ask -- \"帮我规划上海两日游\"\n");
      process.exitCode = 1;
      return;
    }
    const travel = await startSession({ persistSession });
    const unsubscribe = attachPrinter(travel.session);
    try {
      await runPrompt(travel, text);
    } finally {
      unsubscribe();
      travel.dispose();
    }
    return;
  }

  await runRepl(persistSession);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`\n配置错误：${error.message}\n`);
  } else {
    console.error("\n启动失败：", error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
});