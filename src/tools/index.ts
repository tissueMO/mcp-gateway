import type { ToolModule } from './tool.js';
import type { Identity } from '../settings.js';

import { callApi } from './call-api.js';
import { shoppingListItems, shoppingAddItem, shoppingCompleteItems } from './shopping.js';
import {
  schedulerListSchedules,
  schedulerGetTimeline,
  schedulerCreateSpot,
  schedulerCreateSilence,
} from './scheduler.js';

const MODULES: Record<string, { scope: string; tool: ToolModule }> = {
  call_api: { scope: 'api.call', tool: callApi },
  shopping_list_items: { scope: 'shopping.read', tool: shoppingListItems },
  shopping_add_item: { scope: 'shopping.add', tool: shoppingAddItem },
  shopping_complete_items: { scope: 'shopping.complete', tool: shoppingCompleteItems },
  scheduler_list_schedules: { scope: 'scheduler.read', tool: schedulerListSchedules },
  scheduler_get_timeline: { scope: 'scheduler.read', tool: schedulerGetTimeline },
  scheduler_create_spot: { scope: 'scheduler.spot', tool: schedulerCreateSpot },
  scheduler_create_silence: { scope: 'scheduler.silent', tool: schedulerCreateSilence },
};

/**
 * Cognitoのリソースサーバーに登録したスコープを返します。
 */
export function supportedScopes(resource: string) {
  const operations = Object.values(MODULES).map(({ scope }) => resource + '/' + scope);
  return [resource + '/mcp.access', ...new Set(operations)];
}

/**
 * 検証済みのスコープに対応するツールだけを公開します。
 */
export async function availableTools(identity: Identity, requested?: string) {
  const modules = Object.entries(MODULES).filter(
    ([name, { scope }]) =>
      identity.scopes.has(scope) && (requested === undefined || requested === name),
  );

  // 同じ接続先の設定は一度だけ取得
  const settings = new Map<ToolModule['load'], Promise<unknown>>();

  return Promise.all(
    modules.map(async ([name, { tool: module }]) => {
      const setting = settings.get(module.load) ?? module.load();
      settings.set(module.load, setting);

      const tool = module.create(await setting);
      return { name, ...tool };
    }),
  );
}
