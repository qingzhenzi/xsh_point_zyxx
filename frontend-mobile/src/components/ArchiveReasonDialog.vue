<script setup lang="ts">
/** 归档原因弹窗：归档操作统一填写原因（必填，≤100 字，与后端 archiveReason 对齐） */
import { ref, watch } from "vue";
import { showToast } from "vant";

const props = defineProps<{
  show: boolean;
  /** 弹窗标题（默认「归档原因」） */
  title?: string;
  /** 说明文案（如：归档「张三」的 +5 分记录？） */
  message?: string;
  /** 确认按钮文案（默认「确认归档」） */
  confirmText?: string;
  /** 确认按钮颜色（默认 danger） */
  confirmType?: "primary" | "danger";
  /** 输入框占位文案 */
  placeholder?: string;
}>();
const emit = defineEmits<{ (e: "update:show", v: boolean): void; (e: "confirm", reason: string): void }>();

const reason = ref("");

/** 常用原因快选（点击回填，可再编辑） */
const QUICK_REASONS = ["录入错误", "重复记录", "录入有误已更正", "测试数据"];

watch(
  () => props.show,
  (v) => {
    if (v) reason.value = "";
  }
);

function close() {
  emit("update:show", false);
}
function onConfirm() {
  const r = reason.value.trim();
  if (!r) return showToast("请填写原因");
  emit("confirm", r);
  close();
}
</script>

<template>
  <van-popup :show="show" position="bottom" round @update:show="(v: boolean) => emit('update:show', v)">
    <div class="popup-title">{{ title || "归档原因" }}</div>
    <div v-if="message" class="dlg-msg">{{ message }}</div>
    <van-cell-group inset>
      <van-field
        v-model="reason"
        type="textarea"
        rows="2"
        autosize
        maxlength="100"
        show-word-limit
        :placeholder="placeholder ?? '请填写原因（必填，将记入归档记录）'"
      />
    </van-cell-group>
    <div class="quick-row">
      <span v-for="r in QUICK_REASONS" :key="r" class="quick-chip" @click="reason = r">{{ r }}</span>
    </div>
    <div class="popup-foot safe-bottom">
      <van-button block round @click="close">取消</van-button>
      <van-button block round :type="confirmType ?? 'danger'" @click="onConfirm">{{ confirmText || "确认归档" }}</van-button>
    </div>
  </van-popup>
</template>

<style scoped>
.dlg-msg { font-size: 13px; color: #646566; padding: 0 20px 10px; line-height: 1.5; }
.quick-row { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 20px 2px; }
.quick-chip { padding: 5px 12px; border-radius: 14px; background: #f7f8fa; border: 1px solid #ebedf0; font-size: 12px; color: #323233; }
.quick-chip:active { background: #e8f3ff; border-color: #1989fa; color: #1989fa; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
</style>
