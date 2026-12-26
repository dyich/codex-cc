/** 插件装在哪个软件里。Antigravity 的配置（plugin/mcp_config.json）启动插件时会带上这个参数，Claude 的不带。 */
export const HOST_APP = process.argv.includes("--host=antigravity") ? "Antigravity" : "Claude";
