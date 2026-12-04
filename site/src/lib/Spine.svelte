<script>
  import icon from "../assets/icon.png";
  import { version } from "./data.js";

  let { state = "idle" } = $props();
</script>

<!-- The record-sleeve spine: brand mark, vertical wordmark with the catalogue
     number (version), and the sleeve edge on its inner boundary. -->
<aside
  class="fixed left-0 top-0 bottom-0 z-40 hidden w-16 flex-col items-center justify-between border-r border-line bg-canvas py-5 lg:flex"
  aria-hidden="true"
>
  <img src={icon} alt="" width="32" height="32" class="rounded-control" />

  <div
    class="flex flex-1 items-center justify-center font-mono text-tiny tracking-normal text-ink-soft"
    style="writing-mode: vertical-rl; text-orientation: mixed;"
  >
    neritium&nbsp;&nbsp;v{version}
  </div>

  <div class="h-10 w-full"></div>

  <!-- sleeve edge: solid playing, dimmed paused, absent idle -->
  <div class="sleeve-edge absolute right-0 top-0 h-full w-[3px]" data-state={state}></div>
</aside>
