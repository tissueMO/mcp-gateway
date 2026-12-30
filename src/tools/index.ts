import type { ToolModule } from './tool.js';
import { permissions, type Identity } from '../settings.js';

import { callApi } from './call-api.js';
import { shoppingListItems, shoppingAddItem, shoppingCompleteItems } from './shopping.js';

const MODULES: Record<string, ToolModule> = {
  call_api: callApi,
  shopping_list_items: shoppingListItems,
  shopping_add_item: shoppingAddItem,
  shopping_complete_items: shoppingCompleteItems,
};

/**
 * 権限名と同じ名前でツールを登録し、接続設定をリクエスト内で共有します。
 */
export async function availableTools(identity: Identity, requested?: string) {
  // 利用者が委任した操作の選択
  const allowed = await permissions(identity);
  const modules = Object.entries(MODULES).filter(
    ([name]) => allowed.has(name) && (requested === undefined || requested === name),
  );

  // 同じ接続先の設定は一度だけ取得
  const settings = new Map<ToolModule['load'], Promise<unknown>>();

  return Promise.all(
    modules.map(async ([name, module]) => {
      const setting = settings.get(module.load) ?? module.load();
      settings.set(module.load, setting);

      const tool = module.create(await setting);
      return { name, ...tool };
    }),
  );
}
