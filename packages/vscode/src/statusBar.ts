// Status-bar mirror of the server lifecycle. Clicking it shows the log
// channel; the tooltip carries the detail the logs also carry.
import * as vscode from 'vscode';
import type { ServerStatus } from './serverManager';

export class PiChamberStatusBar {
  #item: vscode.StatusBarItem;

  constructor() {
    this.#item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.#item.command = 'pichamber.showLogs';
    this.update({
      state: 'stopped',
      mode: 'managed',
      url: '',
      proxyOrigin: '',
      port: 0,
      error: '',
      detail: '',
    });
    this.#item.show();
  }

  update(status: ServerStatus): void {
    switch (status.state) {
      case 'starting':
        this.#item.text = '$(sync~spin) PiChamber';
        this.#item.tooltip = `PiChamber: starting ${status.detail}`.trim();
        this.#item.backgroundColor = undefined;
        break;
      case 'ready':
        this.#item.text = status.mode === 'remote'
          ? '$(remote) PiChamber'
          : '$(pass-filled) PiChamber';
        this.#item.tooltip = status.mode === 'remote'
          ? `PiChamber: connected to ${status.url}`
          : `PiChamber: ready on port ${status.port}. Click for logs.`;
        this.#item.backgroundColor = undefined;
        break;
      case 'failed':
        this.#item.text = '$(error) PiChamber';
        this.#item.tooltip = `PiChamber: ${status.error || 'server failed'}. Click for logs.`;
        this.#item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        break;
      default:
        this.#item.text = '$(debug-stop) PiChamber';
        this.#item.tooltip = 'PiChamber: server stopped. Click for logs.';
        this.#item.backgroundColor = undefined;
        break;
    }
  }

  dispose(): void {
    this.#item.dispose();
  }
}
