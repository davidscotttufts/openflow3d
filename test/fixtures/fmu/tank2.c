/* A test FMU (FMI 2.0 co-simulation) written for openflow3d's tests: the
   reference tank of src/cosim/tank.ts, dV/dt = gain * inflow - drain * V,
   with the inflow held over each step (exact). The FMI types are declared
   here (the same ABI as the standard's headers) so no header is needed.
   Built by test/cosim-fmu.test.ts when a C compiler is available. */
#include <math.h>
#include <stddef.h>
#include <string.h>

#if defined(_WIN32)
#define EXPORT __declspec(dllexport)
#else
#define EXPORT __attribute__((visibility("default")))
#endif

typedef void *fmi2Component;
typedef void *fmi2ComponentEnvironment;
typedef void *fmi2FMUstate;
typedef unsigned int fmi2ValueReference;
typedef double fmi2Real;
typedef int fmi2Integer;
typedef int fmi2Boolean;
typedef const char *fmi2String;
typedef enum { fmi2OK, fmi2Warning, fmi2Discard, fmi2Error, fmi2Fatal, fmi2Pending } fmi2Status;
typedef enum { fmi2ModelExchange, fmi2CoSimulation } fmi2Type;
typedef enum { fmi2DoStepStatus, fmi2PendingStatus, fmi2LastSuccessfulTime, fmi2Terminated } fmi2StatusKind;
typedef struct {
  void (*logger)(fmi2ComponentEnvironment, fmi2String, fmi2Status, fmi2String, fmi2String, ...);
  void *(*allocateMemory)(size_t, size_t);
  void (*freeMemory)(void *);
  void (*stepFinished)(fmi2ComponentEnvironment, fmi2Status);
  fmi2ComponentEnvironment componentEnvironment;
} fmi2CallbackFunctions;

#define GUID "{a1f0c3d2-0000-4000-8000-7a6e6b000002}"

typedef struct {
  double inflow, level, gain, drain, level0, time;
  int steps;
  int initializing;
  const fmi2CallbackFunctions *cb;
} Tank;

static void say(Tank *t, fmi2Status s, const char *msg) {
  if (t && t->cb && t->cb->logger) t->cb->logger(t->cb->componentEnvironment, "tank", s, s >= fmi2Error ? "logStatusError" : "logAll", msg);
}

EXPORT const char *fmi2GetTypesPlatform(void) { return "default"; }
EXPORT const char *fmi2GetVersion(void) { return "2.0"; }

EXPORT fmi2Component fmi2Instantiate(fmi2String name, fmi2Type type, fmi2String guid, fmi2String resources, const fmi2CallbackFunctions *cb, fmi2Boolean visible, fmi2Boolean loggingOn) {
  (void)name; (void)visible; (void)loggingOn;
  if (!cb || !cb->allocateMemory || !cb->freeMemory) return NULL;
  if (type != fmi2CoSimulation || !guid || strcmp(guid, GUID) != 0 || !resources || strncmp(resources, "file:", 5) != 0) {
    if (cb->logger) cb->logger(cb->componentEnvironment, name, fmi2Error, "logStatusError", "wrong type, GUID or resource location");
    return NULL;
  }
  Tank *t = (Tank *)cb->allocateMemory(1, sizeof(Tank));
  if (!t) return NULL;
  t->gain = 1; t->drain = 0.1; t->cb = cb;
  say(t, fmi2OK, "instantiated");
  return t;
}

EXPORT void fmi2FreeInstance(fmi2Component c) {
  Tank *t = (Tank *)c;
  if (t) t->cb->freeMemory(t);
}

EXPORT fmi2Status fmi2SetupExperiment(fmi2Component c, fmi2Boolean tolDefined, fmi2Real tol, fmi2Real start, fmi2Boolean stopDefined, fmi2Real stop) {
  (void)tolDefined; (void)tol; (void)stopDefined; (void)stop;
  ((Tank *)c)->time = start;
  return fmi2OK;
}

EXPORT fmi2Status fmi2EnterInitializationMode(fmi2Component c) {
  Tank *t = (Tank *)c;
  t->initializing = 1;
  t->level = t->level0;
  return fmi2OK;
}

EXPORT fmi2Status fmi2ExitInitializationMode(fmi2Component c) {
  ((Tank *)c)->initializing = 0;
  return fmi2OK;
}

EXPORT fmi2Status fmi2Terminate(fmi2Component c) { (void)c; return fmi2OK; }
EXPORT fmi2Status fmi2Reset(fmi2Component c) { (void)c; return fmi2Error; }

EXPORT fmi2Status fmi2GetReal(fmi2Component c, const fmi2ValueReference vr[], size_t n, fmi2Real v[]) {
  Tank *t = (Tank *)c;
  for (size_t i = 0; i < n; i++) {
    switch (vr[i]) {
      case 1: v[i] = t->inflow; break;
      case 2: v[i] = t->level; break;
      case 3: v[i] = t->gain; break;
      case 4: v[i] = t->drain; break;
      case 5: v[i] = t->level0; break;
      case 8: v[i] = t->gain * t->inflow - t->drain * t->level; break;
      default: say(t, fmi2Error, "unknown Real value reference"); return fmi2Error;
    }
  }
  return fmi2OK;
}

EXPORT fmi2Status fmi2SetReal(fmi2Component c, const fmi2ValueReference vr[], size_t n, const fmi2Real v[]) {
  Tank *t = (Tank *)c;
  for (size_t i = 0; i < n; i++) {
    switch (vr[i]) {
      case 1: t->inflow = v[i]; break;
      case 3: t->gain = v[i]; break;
      case 4: t->drain = v[i]; break;
      case 5: t->level0 = v[i]; if (t->initializing) t->level = v[i]; break;
      default: say(t, fmi2Error, "this Real cannot be set"); return fmi2Error;
    }
  }
  return fmi2OK;
}

EXPORT fmi2Status fmi2GetInteger(fmi2Component c, const fmi2ValueReference vr[], size_t n, fmi2Integer v[]) {
  Tank *t = (Tank *)c;
  for (size_t i = 0; i < n; i++) {
    if (vr[i] == 6) v[i] = t->steps;
    else { say(t, fmi2Error, "unknown Integer value reference"); return fmi2Error; }
  }
  return fmi2OK;
}
EXPORT fmi2Status fmi2SetInteger(fmi2Component c, const fmi2ValueReference vr[], size_t n, const fmi2Integer v[]) {
  (void)vr; (void)n; (void)v; say((Tank *)c, fmi2Error, "no Integer can be set"); return fmi2Error;
}
EXPORT fmi2Status fmi2GetBoolean(fmi2Component c, const fmi2ValueReference vr[], size_t n, fmi2Boolean v[]) {
  Tank *t = (Tank *)c;
  for (size_t i = 0; i < n; i++) {
    if (vr[i] == 7) v[i] = t->level > 10;
    else { say(t, fmi2Error, "unknown Boolean value reference"); return fmi2Error; }
  }
  return fmi2OK;
}
EXPORT fmi2Status fmi2SetBoolean(fmi2Component c, const fmi2ValueReference vr[], size_t n, const fmi2Boolean v[]) {
  (void)vr; (void)n; (void)v; say((Tank *)c, fmi2Error, "no Boolean can be set"); return fmi2Error;
}
EXPORT fmi2Status fmi2GetString(fmi2Component c, const fmi2ValueReference vr[], size_t n, fmi2String v[]) {
  (void)c; (void)vr; (void)n; (void)v; return fmi2Error;
}
EXPORT fmi2Status fmi2SetString(fmi2Component c, const fmi2ValueReference vr[], size_t n, const fmi2String v[]) {
  (void)c; (void)vr; (void)n; (void)v; return fmi2Error;
}

EXPORT fmi2Status fmi2DoStep(fmi2Component c, fmi2Real t0, fmi2Real h, fmi2Boolean noSetPrior) {
  Tank *t = (Tank *)c;
  (void)noSetPrior;
  if (fabs(t0 - t->time) > 1e-9 * (1 + fabs(t0))) { say(t, fmi2Error, "doStep from the wrong time"); return fmi2Error; }
  if (t->inflow < 0) { say(t, fmi2Error, "negative inflow"); return fmi2Error; }
  if (t->drain == 0) t->level += t->gain * t->inflow * h;
  else {
    double e = exp(-t->drain * h);
    t->level = t->level * e + (t->gain * t->inflow / t->drain) * (1 - e);
  }
  t->time = t0 + h;
  t->steps++;
  return fmi2OK;
}
EXPORT fmi2Status fmi2CancelStep(fmi2Component c) { (void)c; return fmi2Error; }
EXPORT fmi2Status fmi2GetRealStatus(fmi2Component c, fmi2StatusKind k, fmi2Real *v) {
  if (k != fmi2LastSuccessfulTime) return fmi2Discard;
  *v = ((Tank *)c)->time;
  return fmi2OK;
}
EXPORT fmi2Status fmi2GetBooleanStatus(fmi2Component c, fmi2StatusKind k, fmi2Boolean *v) {
  (void)c;
  if (k != fmi2Terminated) return fmi2Discard;
  *v = 0;
  return fmi2OK;
}

EXPORT fmi2Status fmi2GetFMUstate(fmi2Component c, fmi2FMUstate *s) {
  Tank *t = (Tank *)c;
  Tank *copy = (Tank *)t->cb->allocateMemory(1, sizeof(Tank));
  if (!copy) return fmi2Error;
  memcpy(copy, t, sizeof(Tank));
  *s = copy;
  return fmi2OK;
}
EXPORT fmi2Status fmi2SetFMUstate(fmi2Component c, fmi2FMUstate s) {
  if (!s) return fmi2Error;
  memcpy(c, s, sizeof(Tank));
  return fmi2OK;
}
EXPORT fmi2Status fmi2FreeFMUstate(fmi2Component c, fmi2FMUstate *s) {
  Tank *t = (Tank *)c;
  if (s && *s) { t->cb->freeMemory(*s); *s = NULL; }
  return fmi2OK;
}
