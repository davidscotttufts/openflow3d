# Why openflow3d

**Every other way to show a warehouse simulation to the people who pay for it is a video, a slide or a screen share. openflow3d sends them the model.**

They open a link and the simulation runs in their browser. They can pause it, rewind it, click a tote, break an aisle, and ask what the building can really do. Every viewer sees the same run, to the event, on any device. It costs nothing per viewer and needs no install, licence, GPU server or plug-in.

As of December 2026 we found no other open-source library that does this. Among commercial tools, the web options either run the model on a server or cover one kind of system. This page sets out the market, the competition and where openflow3d fits, with sources for every claim.

---

## The short version

| If you need… | The usual answer | With openflow3d |
|---|---|---|
| A buyer to see the proposed system running | A rendered video, or a screen share from the one licensed seat | A link. The real model runs in their tab, live and clickable |
| "What's the capacity?" | A study by a specialist, delivered days later as a PDF | A capacity sweep that finds the knee and names the bottleneck, in about 12 s, on the viewer's own laptop |
| "What if we lose an aisle?" | Another request to the specialist | Break it in the view and watch work reroute |
| Proof the numbers are sound | "Trust our tool" | Same seed, same run, everywhere, plus [published validation](validation.md) against queueing theory |
| 3D that matches the CAD | A separate visualisation package and a second model | One model: the simulation is the 3D view. `openflow3d import plan.dxf` starts it from the drawing |
| An AI assistant that can drive it | Copilots locked inside desktop suites | `openflow3d-mcp`: any MCP client can validate, run, compare and size scenarios |
| Cost per seat | Thousands of dollars a year | Apache-2.0. Free, forever, including commercial use |

---

## The incumbents are powerful and desktop-bound

Material-flow simulation is dominated by mature commercial tools: Siemens Plant Simulation, Rockwell Emulate3D, FlexSim, AnyLogic, Simio and Visual Components. They are very good at what they were built for. In 2025–2026 their investment went in three directions:

- **Photoreal rendering with NVIDIA Omniverse.** Rockwell integrated Omniverse, RTX and OpenUSD into Emulate3D in November 2026 ([Automation World](https://www.automationworld.com/analytics/news/55419158/rockwell-automation-integrates-nvidia-omniverse-into-emulate3d)). Siemens supports the Mega Omniverse Blueprint ([NVIDIA, GTC 2026](https://blogs.nvidia.com/blog/gtc-2026-virtual-worlds-physical-ai/)).
- **AI copilots.** Simio shipped built-in MCP support in September 2026 ([Business Wire](https://www.financialcontent.com/article/bizwire-2026-9-23-aegis-software-introduces-ai-powered-interaction-for-process-simulation-and-planning-in-simio)). Siemens' Plant Simulation X Copilot writes SimTalk code ([Siemens](https://blogs.sw.siemens.com/tecnomatix/ai-for-discrete-event-simulation-how-plant-simulation-x-copilot-accelerates-simtalk-programming/)).
- **Server-side web front ends.** AnyLogic 9 has a browser UI, but models run in AnyLogic Cloud ([release notes](https://anylogic.help/9/anylogic/introduction/release-notes.html)). Siemens showed "Optimize My Plant" web apps for non-specialists at Realize LIVE 2026 ([Siemens](https://blogs.sw.siemens.com/tecnomatix/?p=12574)).

Every one of those web routes keeps the simulation on a server. Omniverse and Unreal reach a browser by **pixel streaming** from cloud GPUs ([Epic](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-pixel-streaming-in-unreal-engine)). That costs money for every viewer-minute, and one study measured **delays above 250 ms even on the same machine** ([arXiv 2504.18200](https://arxiv.org/pdf/2504.18200)).

Cost and difficulty are the complaints that keep coming back:

- **Price.** FlexSim is about $6,000 a year per standalone subscription through resellers, and G2 users rate its cost at the top of the scale ([G2](https://www.g2.com/products/flexsim/pricing)). A third party lists AnyLogic Professional at about $18,990 or more per seat ([CheckThat](https://checkthat.ai/brands/anylogic/pricing)).
- **Learning curve.** Reviewers cite steep learning curves and slow large models ([G2 on FlexSim](https://g2.com/products/flexsim/reviews?page=2); [Capterra on AnyLogic](https://capterra.com/p/95940/AnyLogic/reviews/)). A March 2026 paper says the major tools "still require substantial domain expertise" ([MDPI](https://www.mdpi.com/2076-3417/16/7/3301)).

Visual Components' Experience Web embeds simulations in web pages ([GetApp](https://www.getapp.com/simulation-software/a/visual-components)).

**What openflow3d does differently:**
- The simulation runs **in the client**, deterministic, from a static file host.
- Ten thousand viewers cost the same as one in compute.
- It works offline, on a trade-show floor and inside a single HTML file.
- Everyone who opens the link sees the identical run, so a number in a meeting can be checked afterwards by anyone.

---

## Integrators sell with services; buyers want answers

The automation integrators we looked at treat simulation as an internal engineering or operations tool, not something the buyer can open:

- **Dematic** showed an Omniverse "AI Control Tower" twin of its own Solutions Center at GTC 2025 ([Dematic](https://www.dematic.com/en-us/newsroom/press-releases/2025/dematic-showcases-ai-generated-digital-twin-at-2025-gtc-conference/)).
- **Körber** is building physics-based warehouse twins with NVIDIA ([MMH](https://www.mmh.com/article/koerber_nvidia_team_to_create_digital_twins_of_warehouses_and_logistics_facilities)).
- **SSI Schaefer's** WAMAS Emulation Center tests software against emulated PLCs ([SSI Schaefer](https://ssi-schaefer.com/en-de/software/wamas-software-solutions/wamas-emulation-center)).
- **Swisslog's** SynQ Digital Twin is for live operations ([Swisslog](https://www.swisslog.com/da-dk/products-systems-solutions/overview-by-products/synq-redirect)).

The only self-serve tools buyers can use are in the AutoStore ecosystem. Kardex's StoreX Calculator turns a few inputs into cost, ROI and a 3D layout ([Kardex](https://www.kardex.com/en-us/products/autostore/storex-calculator)). AutoStore's Grid Designer offers a simulator after a consultation ([AutoStore](https://www.autostoresystem.com/insights/discover-grid-designer-advanced-3d-warehouse-design-simulation)). Both work because a modular grid is easy to parameterise.

**openflow3d gives every other kind of system the same thing:** conveyors, shuttle aisles, lifts, sorters, robots, workstations and fleets. Each is a full simulation, not a form, and can be shared as a link.

Buyers are asking for exactly this:

- **Simulation is becoming part of the bid.** Operators increasingly require simulation models as part of proposals ([Rockwell](https://rockwellautomation.com/en-au/company/news/magazines/warehouse-emulation.html)). "One of the biggest questions executives want to know is what will the capacity, the throughput, of this building" be ([MMH](https://www.mmh.com/article/real_benefits_with_simulation/Software)).
- **Buyers have been burned.** One in four regret their automation choice ([SCMR](https://www.scmr.com/article/before-buying-warehouse-automation-clarify-who-owns-performance/Warehouse_Automation)). Gartner reports that 76% of logistics initiatives miss budget, timeline or KPIs ([Fast Company](https://www.fastcompany.com/91588910/5-lessons-to-scale-warehouse-automation)).
- **Decisions are made by committees, over months.** Purchases can take up to three years from study to go-live ([SupplyChainBrain](https://www.supplychainbrain.com/articles/38485-watch-how-to-know-if-youre-ready-to-automate-your-warehouse)). Most of the people deciding were never in the demo; a link reaches them.

---

## Open source has engines or viewers, never both

We searched GitHub, npm and PyPI. **No published library combines a discrete-event engine, intralogistics equipment and a real-time web renderer**, except openflow3d.

| Project | What it is | What it lacks |
|---|---|---|
| [SimPy](https://pypistats.org/packages/simpy) | The most popular Python DES library, about 676,000 downloads a month | No visualisation at all, and no equipment models |
| [Salabim](https://www.salabim.org/manual/3dAnimation.html) | Python DES with desktop 3D animation | Can't run in a browser |
| [JaamSim](https://github.com/jaamsim/jaamsim) | Java desktop simulator, Apache-2.0 | No browser export |
| [simjs](https://www.npmjs.com/package/simjs), [discrete-sim](https://www.npmjs.com/package/discrete-sim) | JavaScript DES engines | Tens of downloads a week, no 3D, no equipment |
| [Isaac Sim](https://github.com/isaac-sim/IsaacSim), Open-RMF, openTCS | Robotics and fleet stacks | Need GPUs or servers, not a browser tab |
| [WareTwin](https://github.com/WayneChou-bot/WareTwin) | A React Three Fiber warehouse demo app | An app, not a library; needs a Python server |

**What that table leaves open is exactly what openflow3d does:**
- A library, not an app.
- An engine and a renderer **built as one thing**.
- Event-exact determinism with `seek(t)`, backwards too.
- Workers, an embed protocol and a single-file offline build.
- Validated queueing behaviour.
- Drop-in for three.js (about 42 million npm downloads a week) and react-three-fiber (about 9 million) ([npm](https://www.npmjs.com/package/three); [pmndrs](https://github.com/pmndrs/react-three-fiber)).

Coming from SimPy? [Here's the mapping](from-simpy.md).

---

## Where openflow3d wins

1. **The link is the deliverable.** No install, no licence, no GPU server, no per-viewer cost. It opens on a phone, a tablet, a projector or an offline laptop.
2. **The model is the picture.** The simulation and the 3D view are one thing, so what people see is what was computed, and a second visual model can't drift from it.
3. **Proof, not promises.**
   - Same scenario and seed, same run, on every machine.
   - Waits within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues ([validation](validation.md)).
   - 20,000 loads moving and queueing in one tab, about 2.5 ms per simulation step ([performance](performance.md)).
4. **Answers, not just animation.**
   - [Capacity sweeps](capacity.md) find the throughput knee and name the binding resource, in seconds, on the viewer's own machine.
   - Bottleneck callouts, heat maps and failure injection with rerouting.
5. **From drawing to running model.** `openflow3d import plan.dxf`, conveyor-graph import from planning exports, and a JSON scenario format with a schema ([import](import.md)).
6. **Plays well with the big stacks.** USDZ (OpenUSD) export for Omniverse and Blender ([OpenUSD and WebGPU](usd-webgpu.md)). Live VDA 5050 vehicles over MQTT or WebSocket ([live data](live.md)). WebGPU when the browser has it.
7. **AI-native from day one.** An MCP server lets Claude, Copilot and other assistants validate, run, compare and size scenarios ([AI assistants](ai.md)). The equipment behaviour is already verified, so assistants assemble models from tested parts instead of writing logic from scratch. Agent-written simulations otherwise fail silently ([arXiv 2611.10602](https://arxiv.org/abs/2611.10602v2)).
8. **Open, for good.** Apache-2.0, strict TypeScript, no runtime dependencies in the core, a frozen 1.0 API.

## Where the incumbents still win

Credibility means saying this plainly. Use a commercial suite, alongside openflow3d if you like, when you need:

- **Virtual commissioning** against real PLCs (Emulate3D's home ground).
- **Physics and robotics**: rigid-body contact, grasping, sensor simulation (Isaac Sim, Omniverse).
- **Photoreal rendering** for marketing stills.
- **Decades of vendor-validated libraries** and the support contracts that go with them.

openflow3d does flow logic, not physics, on purpose. It keeps runs fast, repeatable and light enough for a browser tab. Many teams model once in a DES suite for engineering and again in a visual tool for sales. openflow3d is built to replace the second model.

---

## The market

- **Warehouse automation keeps growing.** Order intake rose 7% in 2025, with about 6% expected for 2026 ([Interact Analysis via Logistics Management](https://www.logisticsmgmt.com/article/interact_analysis_bumps_up_its_warehouse_automation_market_forecast)). Roland Berger projects 7–10% a year through 2030 ([Roland Berger](https://www.rolandberger.com/en/Insights/Publications/Material-Handling-and-Warehouse-Automation-Outlook.html)).
- **Mobile robots lead the growth.** Interact projects about 19% a year to roughly $14 billion by 2030 ([Robotics 24/7](https://www.robotics247.com/article/report-mobile-robots-market-outpaces-fixed-automation-with-19-annual-growth-to-2030)). openflow3d models AMR, AGV and forklift fleets, and shows real ones live over VDA 5050.
- **Demand is moving to mid-sized and brownfield sites.** Retrofit and brownfield work is 65–70% of US spend, and budgets grow fastest at sites under 100,000 sq ft ([L.E.K., 2026](https://www.lek.com/sites/default/files/2026-06/us-warehouse-automation-next-act-broadening-automation-opportunity-ei.pdf)). Those buyers can't justify a simulation department, but they can open a link.
- **Cost is the main barrier to digital twins.** 38% of manufacturers name it as the top inhibitor ([ABI Research](https://www.abiresearch.com/press/factory-digital-twins-deliver-30-downtime-reduction-as-manufacturers-shift-toward-modular-roi-driven-deployments)). Free and client-side removes it.
- **Discrete-event simulation software** is a roughly $1.5–2.2 billion niche ([Intel Market Research](https://www.intelmarketresearch.com/discrete-event-simulation-software-market-41989); [TBRC](https://www.thebusinessresearchcompany.com/report/discrete-event-simulation-software-market-report)). It is held by a handful of desktop vendors, with no open web-native option until now.
- **The standards are open.**
  - VDA 5050 v3 adds visualisation and free navigation ([VDA](https://www.vda.de/en/press/press-releases/2026/260421_PM_VDA_5050_EN)).
  - OpenUSD builds to WebAssembly ([AOUSD](https://aousd.org/blog/openusd-v26-03/)).
  - WebGPU ships in every major browser ([web.dev](https://web.dev/blog/webgpu-supported-major-browsers)).
  - openflow3d is built on all three.

One honest limit: no study we found measures whether interactive demos raise win rates. The case rests on what buyers say they need (capacity answers, proof and lower cost), and that is exactly what a shared, deterministic model delivers.

---

## Who it's for

- **Integrators and equipment makers:** send every prospect the proposed system as a running model, with its capacity and its bottleneck, instead of a video.
- **Operators and consultants:** test layouts, peaks and failures without a seat licence, and share the result with the whole committee.
- **Software teams:** embed a live 3D flow view in a WMS, WCS, MES or planning tool with one npm package and React components.
- **Robotics and fleet vendors:** show your vehicles in the customer's building, simulated or live from VDA 5050.
- **Educators and researchers:** a validated, open DES engine with 3D that students can open from a link.

### [▶ Open the live fulfilment centre](https://davidscotttufts.github.io/openflow3d/) · [Start in StackBlitz](https://stackblitz.com/github/davidscotttufts/openflow3d/tree/main/examples/starter?file=src/main.ts) · [5-minute tutorial](tutorial.md)

---

<sub>Research compiled December 2026 from public sources, linked inline. Prices and download counts are third-party snapshots and change over time. Product names are trademarks of their owners. They are mentioned for comparison only and do not imply endorsement. Corrections are welcome: open an issue.</sub>
