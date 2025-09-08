// get-stars.js
import axios from "axios";
import fs from "fs";
import path from "path";

const USERNAME = "xuanxuan321"; // ⚡ 修改成你的 GitHub 用户名
const TOKEN = process.env.GITHUB_TOKEN;
const PER_PAGE_SIMPLE = 100; // 简单模式下每页数量
const PER_PAGE_README = 50; // README模式下每页数量（保持原来的）
const CACHE_FILE = ".cache.json"; // 缓存文件
const PROGRESS_FILE = ".progress.json"; // 进度文件

// GitHub API 限制：5000次/小时，约1.39次/秒，我们设置为1次/1.5秒保险一些
const RATE_LIMIT_DELAY = 1500; // 毫秒

const client = axios.create({
  baseURL: "https://api.github.com",
  headers: {
    Accept: "application/vnd.github+json",
    Authorization: TOKEN ? `token ${TOKEN}` : undefined,
  },
});

// 加载缓存
function loadCache() {
  if (fs.existsSync(CACHE_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(CACHE_FILE, "utf-8"));
    } catch (err) {
      console.warn("⚠️ 缓存文件损坏，将重新开始");
      return {};
    }
  }
  return {};
}

// 保存缓存
function saveCache(cache) {
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

// 加载进度
function loadProgress() {
  if (fs.existsSync(PROGRESS_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(PROGRESS_FILE, "utf-8"));
    } catch (err) {
      console.warn("⚠️ 进度文件损坏，将重新开始");
      return { page: 1, processedRepos: [], mode: null };
    }
  }
  return { page: 1, processedRepos: [], mode: null };
}

// 保存进度
function saveProgress(progress) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

// 清理临时文件
function cleanupTempFiles() {
  try {
    if (fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
    if (fs.existsSync(PROGRESS_FILE)) fs.unlinkSync(PROGRESS_FILE);
    console.log("🧹 已清理缓存和进度文件");
  } catch (err) {
    console.warn("⚠️ 清理临时文件时出错:", err.message);
  }
}

async function fetchStars(page = 1, mode = "simple") {
  const perPage = mode === "--simple" ? PER_PAGE_SIMPLE : PER_PAGE_README;

  try {
    const res = await client.get(`/users/${USERNAME}/starred`, {
      params: { per_page: perPage, page },
    });

    // 检查是否接近限流
    const remaining = parseInt(res.headers["x-ratelimit-remaining"] || "0");
    const reset = parseInt(res.headers["x-ratelimit-reset"] || "0");

    if (remaining < 100) {
      const resetTime = new Date(reset * 1000);
      console.warn(
        `⚠️ API限流警告: 剩余 ${remaining} 次请求，重置时间: ${resetTime.toLocaleString()}`
      );
    }

    return res.data;
  } catch (err) {
    if (err.response?.status === 403) {
      const resetTime = new Date(
        parseInt(err.response.headers["x-ratelimit-reset"] || "0") * 1000
      );
      throw new Error(
        `API限流: ${
          err.response.data.message
        }，重置时间: ${resetTime.toLocaleString()}`
      );
    }
    throw err;
  }
}

async function fetchReadme(owner, repo, cache = {}) {
  const repoKey = `${owner}/${repo}`;

  // 检查缓存
  if (cache[repoKey]) {
    console.log(`📋 使用缓存: ${repoKey}`);
    return cache[repoKey];
  }

  try {
    const res = await client.get(`/repos/${owner}/${repo}/readme`);
    let readme = "";
    if (res.data?.content) {
      const buff = Buffer.from(res.data.content, "base64");
      readme = buff.toString("utf-8");
    }

    // 保存到缓存
    cache[repoKey] = readme;
    return readme;
  } catch (err) {
    console.warn(`⚠️  ${owner}/${repo} 没有 README 或获取失败`);
    const emptyReadme = "";
    cache[repoKey] = emptyReadme; // 即使是空的也缓存，避免重复请求
    return emptyReadme;
  }
}

function writeMarkdown(allStars) {
  const lines = allStars.map(
    (repo) =>
      `### [${repo.name}](${repo.url})\n\n` +
      `语言: ${repo.language || "N/A"} | ⭐ ${repo.stars}\n\n` +
      `${repo.description || "No description"}\n\n---\n`
  );
  fs.writeFileSync("stars.md", lines.join("\n"));
  console.log(`📄 Markdown 已生成: stars.md`);
}

function prepareOutputDir() {
  const outDir = path.resolve("output");
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir);
  return outDir;
}

async function main() {
  const mode = process.argv[2]; // 参数: --simple 或 --readme
  const isResume = process.argv.includes("--resume"); // 是否恢复执行

  if (!["--simple", "--readme"].includes(mode)) {
    console.error("❌ 请使用参数: --simple 或 --readme");
    console.error("💡 可以添加 --resume 参数来恢复上次中断的任务");
    process.exit(1);
  }

  // 加载缓存和进度
  const cache = loadCache();
  let progress = loadProgress();
  let shouldKeepExistingFiles = false; // 是否保留现有文件

  // 检查是否需要恢复之前的任务
  if (isResume && progress.mode && progress.mode !== mode) {
    console.warn(
      `⚠️ 上次任务模式是 ${progress.mode}，当前模式是 ${mode}，将重新开始`
    );
    progress = { page: 1, processedRepos: [], mode: mode };
    shouldKeepExistingFiles = false;
  } else if (isResume && progress.mode) {
    // 直接恢复模式
    shouldKeepExistingFiles = true;
  } else if (
    !isResume &&
    (progress.mode || progress.processedRepos.length > 0)
  ) {
    console.log("🔄 检测到上次未完成的任务:");
    console.log(`   上次模式: ${progress.mode || "未知"}`);
    console.log(`   已处理: ${progress.processedRepos.length} 个仓库`);
    console.log(`   当前页: ${progress.page}`);
    console.log("");
    console.log("请选择操作:");
    console.log("  1) 继续上次任务 (相当于 --resume)");
    console.log("  2) 重新开始");
    console.log("");

    // 等待用户输入
    const readline = await import("readline");
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const answer = await new Promise((resolve) => {
      rl.question("请输入选择 (1 或 2): ", (input) => {
        rl.close();
        resolve(input.trim());
      });
    });

    if (answer === "1") {
      console.log("✅ 继续上次任务");
      // 保持当前progress，相当于--resume模式
      if (progress.mode !== mode) {
        console.warn(
          `⚠️ 上次任务模式是 ${progress.mode}，当前模式是 ${mode}，将重新开始`
        );
        progress = { page: 1, processedRepos: [], mode: mode };
        shouldKeepExistingFiles = false;
      } else {
        shouldKeepExistingFiles = true;
      }
    } else if (answer === "2") {
      console.log("🔄 重新开始");
      progress = { page: 1, processedRepos: [], mode: mode };
      shouldKeepExistingFiles = false;
    } else {
      console.error("❌ 无效选择，默认重新开始");
      progress = { page: 1, processedRepos: [], mode: mode };
      shouldKeepExistingFiles = false;
    }
  } else if (isResume && !progress.mode) {
    console.log("📋 没有找到可恢复的任务，将重新开始");
    progress = { page: 1, processedRepos: [], mode: mode };
    shouldKeepExistingFiles = false;
  }

  progress.mode = mode;

  // 如果是 readme 模式，处理 output 文件夹
  let outDir = null;
  if (mode === "--readme") {
    if (shouldKeepExistingFiles) {
      outDir = path.resolve("output");
      if (!fs.existsSync(outDir)) {
        fs.mkdirSync(outDir);
      }
      console.log(`📂 继续使用现有 output 文件夹`);
    } else {
      outDir = prepareOutputDir();
      console.log(`📂 已清理并准备 output 文件夹`);
    }
  }

  let page = progress.page;
  let allStars = [...progress.processedRepos]; // 恢复已处理的数据
  let consecutiveErrors = 0;
  const MAX_CONSECUTIVE_ERRORS = 3;

  console.log(
    `🚀 开始处理，从第 ${page} 页开始，已有 ${allStars.length} 个仓库`
  );

  try {
    while (true) {
      try {
        console.log(`📄 正在获取第 ${page} 页...`);
        const stars = await fetchStars(page, mode);

        if (stars.length === 0) {
          console.log("📄 没有更多数据了");
          break;
        }

        consecutiveErrors = 0; // 重置错误计数

        if (mode === "--simple") {
          // 简单模式：批量处理，无需逐个延迟
          const newRepos = stars.filter(
            (repo) => !allStars.some((star) => star.name === repo.full_name)
          );

          const newItems = newRepos.map((repo) => ({
            name: repo.full_name,
            description: repo.description,
            url: repo.html_url,
            language: repo.language,
            stars: repo.stargazers_count,
            updated_at: repo.updated_at,
          }));

          allStars.push(...newItems);
          progress.processedRepos = allStars;
          saveProgress(progress);

          console.log(
            `✅ 批量处理了 ${newItems.length} 个仓库，总计: ${allStars.length}`
          );
        } else {
          // README 模式：逐个处理，需要获取 README
          for (let i = 0; i < stars.length; i++) {
            const repo = stars[i];
            const repoFullName = repo.full_name;

            // 检查是否已经处理过
            if (allStars.some((star) => star.name === repoFullName)) {
              console.log(`⏭️  跳过已处理: ${repoFullName}`);
              continue;
            }

            try {
              const item = {
                name: repo.full_name,
                description: repo.description,
                url: repo.html_url,
                language: repo.language,
                stars: repo.stargazers_count,
                updated_at: repo.updated_at,
              };

              const [owner, name] = repo.full_name.split("/");

              // 检查文件是否已存在（恢复模式）
              const filePath = path.join(outDir, `${owner}__${name}.md`);
              if (!fs.existsSync(filePath)) {
                console.log(`📖 正在获取 README: ${repoFullName}`);
                const readme = await fetchReadme(owner, name, cache);
                fs.writeFileSync(filePath, readme || "No README found");

                // 保存缓存（每次获取新README后保存）
                saveCache(cache);

                // 限流延迟
                await new Promise((r) => setTimeout(r, RATE_LIMIT_DELAY));
              } else {
                console.log(`📋 README已存在: ${repoFullName}`);
              }

              allStars.push(item);
              progress.processedRepos = allStars;

              // 每处理完一个仓库就保存进度
              saveProgress(progress);

              console.log(`✅ 已处理: ${repo.full_name} (${allStars.length})`);
            } catch (repoErr) {
              console.error(
                `❌ 处理仓库 ${repoFullName} 时出错: ${repoErr.message}`
              );
              // 单个仓库出错不影响整体流程，继续处理下一个
              continue;
            }
          }
        }

        console.log(`📦 第 ${page} 页完成，总计: ${allStars.length} 个仓库`);
        page++;
        progress.page = page;
        saveProgress(progress);

        // 页与页之间的延迟（简单模式更短）
        const pageDelay = mode === "--simple" ? 500 : 1000;
        await new Promise((r) => setTimeout(r, pageDelay));
      } catch (pageErr) {
        consecutiveErrors++;
        console.error(
          `❌ 获取第 ${page} 页时出错 (连续错误 ${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${pageErr.message}`
        );

        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          throw new Error(
            `连续 ${MAX_CONSECUTIVE_ERRORS} 次失败，任务中止。当前进度已保存，可使用 --resume 参数恢复。`
          );
        }

        // 如果是限流错误，等待更长时间
        if (pageErr.message.includes("限流")) {
          console.log("⏳ 遇到限流，等待 60 秒后重试...");
          await new Promise((r) => setTimeout(r, 60000));
        } else {
          console.log("⏳ 等待 10 秒后重试...");
          await new Promise((r) => setTimeout(r, 10000));
        }
      }
    }

    // 成功完成，生成最终文件
    if (mode === "--simple") {
      writeMarkdown(allStars);
    } else {
      fs.writeFileSync("stars.json", JSON.stringify(allStars, null, 2));
      console.log(`📄 项目信息已保存到 stars.json，README 单独存放在 output/`);
    }

    // 清理临时文件
    cleanupTempFiles();
    console.log("🎉 导出完成");
  } catch (err) {
    console.error(`💥 任务中断: ${err.message}`);
    console.error(
      `📍 失败位置: 第 ${page} 页，已处理 ${allStars.length} 个仓库`
    );
    console.error(`🔄 使用命令恢复: node get-stars.js ${mode} --resume`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("❌ 出错了:", err.message);
});
