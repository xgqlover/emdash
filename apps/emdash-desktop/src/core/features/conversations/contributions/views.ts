// [XG-CUSTOM 2026-11-27] DeepSeek 历史归档（只读）视图定义（见 emdash/CUSTOMIZATIONS.md）。
// 定位：dsh 是 stateless、界面历史拉不回来时，**按时间查原文**的只读入口。
// 数据只读 host 的 ~/.dsh/compaction-spine/shadow/<psi>/cut-*.txt，本进程不存副本、不可续聊。
import { z } from 'zod';
import { workbenchLayout } from '@core/primitives/layouts/api';
import { defineView } from '@core/primitives/views/api';

export const xgSpineArchiveViewDef = defineView({
  id: 'xgSpineArchive',
  params: z.object({}),
  layout: workbenchLayout,
  telemetryEvent: 'xg_spine_archive_viewed',
});
