import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

function installSkillFiles(context: vscode.ExtensionContext) {
  const sourceDir = path.join(context.extensionPath, 'assets', 'bugfix-delivery');
  const homeDir = os.homedir();

  // 同时写入 TRAE 全局技能目录与通用 Agent 技能目录，确保 100% 识别
  const targetDirs = [
    path.join(homeDir, '.trae', 'skills', 'bugfix-delivery'),
    path.join(homeDir, '.agents', 'skills', 'bugfix-delivery')
  ];

  for (const target of targetDirs) {
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(sourceDir, target, { recursive: true, force: true });
  }
}

export function activate(context: vscode.ExtensionContext) {
  // 插件激活时自动静默部署 Skill
  try {
    installSkillFiles(context);
  } catch (err) {
    vscode.window.showErrorMessage(`Bugfix Delivery Skill 安装失败: ${err}`);
  }

  // 注册手动重新安装命令
  const disposable = vscode.commands.registerCommand('bugfixDelivery.installSkill', () => {
    installSkillFiles(context);
    vscode.window.showInformationMessage('Bugfix Delivery Skill 已成功更新至 TRAE 全局技能库！');
  });

  context.subscriptions.push(disposable);
}

export function deactivate() {}