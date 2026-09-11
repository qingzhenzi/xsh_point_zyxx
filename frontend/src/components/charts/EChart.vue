<script lang="ts">
import { onMounted, onBeforeUnmount, ref, watch, type PropType, defineComponent, h } from "vue";
import * as echarts from "echarts/core";
import { LineChart, BarChart, PieChart } from "echarts/charts";
import { GridComponent, TooltipComponent, LegendComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([LineChart, BarChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

/** 轻量 echarts 封装：传入 option 自动渲染，容器尺寸变化自适应 */
export default defineComponent({
  name: "EChart",
  props: {
    option: { type: Object as PropType<echarts.EChartsCoreOption>, required: true },
    height: { type: String, default: "260px" },
  },
  emits: { "chart-click": (params: unknown) => true },
  setup(props, { emit }) {
    const el = ref<HTMLDivElement>();
    let chart: echarts.ECharts | null = null;
    const ro = new ResizeObserver(() => chart?.resize());

    onMounted(() => {
      if (!el.value) return;
      chart = echarts.init(el.value);
      chart.setOption(props.option);
      chart.on("click", (params) => emit("chart-click", params));
      ro.observe(el.value);
    });
    watch(
      () => props.option,
      (opt) => chart?.setOption(opt, true),
      { deep: true }
    );
    onBeforeUnmount(() => {
      ro.disconnect();
      chart?.dispose();
      chart = null;
    });
    return () => h("div", { ref: el, style: { width: "100%", height: props.height } });
  },
});
</script>

