// [XG-CUSTOM 2026-11-27] 归档视图注册（照 xg-console 的范式：defineViewRuntime + slots.main）。
import { defineViewRuntime } from '@core/primitives/views/react';
import { xgSpineArchiveViewDef } from '../contributions/views';
import { SpineArchiveView } from './spine-archive-view';
import { listSpineCutFiles, readSpineText } from './spine-archive/spine-archive-wiring';

function SpineArchiveMainPanel() {
  return (
    <SpineArchiveView deps={{ listCutFiles: listSpineCutFiles, readText: readSpineText as never }} />
  );
}

export const xgSpineArchiveViewRuntime = defineViewRuntime(xgSpineArchiveViewDef, {
  slots: { wrap: ({ children }) => <>{children}</>, main: SpineArchiveMainPanel },
});
