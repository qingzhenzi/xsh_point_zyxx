<script setup lang="ts">
/** 附件上传（对齐桌面发分附件：单个 ≤ 5MB，最多 5 个；v-model 绑定原始 File[]） */
import { ref, watch } from "vue";
import { showToast, type UploaderFileListItem } from "vant";

const props = withDefaults(
  defineProps<{
    /** 最多几个 */
    max?: number;
    /** 单个上限 MB */
    maxSizeMb?: number;
  }>(),
  { max: 5, maxSizeMb: 5 }
);

/** 原始文件列表（父组件提交后置空即可清空） */
const files = defineModel<File[]>({ default: () => [] });

/** van-uploader 内部展示（含预览） */
const fileList = ref<UploaderFileListItem[]>([]);

watch(
  () => files.value,
  (v) => {
    if (!v.length && fileList.value.length) fileList.value = [];
  }
);

function syncFromList() {
  files.value = fileList.value.map((i) => i.file).filter((f): f is File => !!f);
}

function beforeRead(file: File | File[]) {
  const arr = Array.isArray(file) ? file : [file];
  if (fileList.value.length + arr.length > props.max) {
    showToast(`最多上传 ${props.max} 个附件`);
    return false;
  }
  for (const f of arr) {
    if (f.size > props.maxSizeMb * 1024 * 1024) {
      showToast(`附件「${f.name}」超过 ${props.maxSizeMb}MB 限制`);
      return false;
    }
  }
  return true;
}

function onChange() {
  syncFromList();
}
</script>

<template>
  <div class="files-upload">
    <!-- 注意：vant4 Uploader 的 v-model 就是文件列表（modelValue），不存在 file-list 属性；
         accept=""：附件不限类型（图片/PDF/Office 均可），vant 默认 image/* 会导致非图片文件选不进来 -->
    <van-uploader
      v-model="fileList"
      :max-count="max"
      accept=""
      multiple
      :before-read="beforeRead"
      :after-read="onChange"
      :deletable="true"
      :preview-options="{ closeable: true }"
      @delete="onChange"
    />
    <div class="upload-hint">最多 {{ max }} 个，单个 ≤ {{ maxSizeMb }}MB</div>
  </div>
</template>

<style scoped>
.files-upload { padding: 10px 16px; }
.upload-hint { font-size: 11px; color: #c8c9cc; margin-top: 6px; }
</style>
