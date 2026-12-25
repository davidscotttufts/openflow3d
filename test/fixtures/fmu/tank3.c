/* A test FMU (FMI 3.0 co-simulation) written for openflow3d's tests: the
   reference tank of src/cosim/tank.ts, as tank2.c, with an Int32 step count,
   a Boolean overflow flag and a UInt8 parameter. The FMI types are declared
   here (the same ABI as the standard's headers) so no header is needed.
   Built by test/cosim-fmu.test.ts when a C compiler is available. */
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define EXPORT __declspec(dllexport)
#else
#define EXPORT __attribute__((visibility("default")))
#endif

typedef void *fmi3Instance;
typedef void *fmi3InstanceEnvironment;
typedef void *fmi3FMUState;
typedef uint32_t fmi3ValueReference;
typedef enum { fmi3OK, fmi3Warning, fmi3Discard, fmi3Error, fmi3Fatal } fmi3Status;
typedef void (*fmi3LogMessageCallback)(fmi3InstanceEnvironment, fmi3Status, const char *, const char *);

#define TOKEN "{a1f0c3d2-0000-4000-8000-7a6e6b000003}"

typedef struct {
  double inflow, level, gain, drain, level0, time;
  int32_t steps;
  uint8_t alarmAt;
  bool initializing;
  fmi3InstanceEnvironment env;
  fmi3LogMessageCallback log;
} Tank;

static void say(Tank *t, fmi3Status s, const char *msg) {
  if (t && t->log) t->log(t->env, s, s >= fmi3Error ? "logStatusError" : "logEvents", msg);
}

EXPORT const char *fmi3GetVersion(void) { return "3.0"; }

EXPORT fmi3Instance fmi3InstantiateCoSimulation(const char *name, const char *token, const char *resourcePath, bool visible, bool loggingOn, bool eventModeUsed,
                                                bool earlyReturnAllowed, const fmi3ValueReference req[], size_t nReq, fmi3InstanceEnvironment env,
                                                fmi3LogMessageCallback log, void *intermediateUpdate) {
  (void)name; (void)visible; (void)loggingOn; (void)req; (void)nReq; (void)intermediateUpdate;
  size_t n = resourcePath ? strlen(resourcePath) : 0;
  if (!token || strcmp(token, TOKEN) != 0 || eventModeUsed || earlyReturnAllowed || n == 0 || (resourcePath[n - 1] != '/' && resourcePath[n - 1] != '\\')) {
    if (log) log(env, fmi3Error, "logStatusError", "wrong token, mode or resource path");
    return NULL;
  }
  Tank *t = (Tank *)calloc(1, sizeof(Tank));
  if (!t) return NULL;
  t->gain = 1; t->drain = 0.1; t->alarmAt = 10; t->env = env; t->log = log;
  say(t, fmi3OK, "instantiated");
  return t;
}

EXPORT void fmi3FreeInstance(fmi3Instance i) { free(i); }

EXPORT fmi3Status fmi3EnterInitializationMode(fmi3Instance i, bool tolDefined, double tol, double start, bool stopDefined, double stop) {
  Tank *t = (Tank *)i;
  (void)tolDefined; (void)tol; (void)stopDefined; (void)stop;
  t->time = start;
  t->initializing = true;
  t->level = t->level0;
  return fmi3OK;
}
EXPORT fmi3Status fmi3ExitInitializationMode(fmi3Instance i) { ((Tank *)i)->initializing = false; return fmi3OK; }
EXPORT fmi3Status fmi3Terminate(fmi3Instance i) { (void)i; return fmi3OK; }

EXPORT fmi3Status fmi3GetFloat64(fmi3Instance i, const fmi3ValueReference vr[], size_t n, double v[], size_t nv) {
  Tank *t = (Tank *)i;
  if (nv != n) return fmi3Error;
  for (size_t k = 0; k < n; k++) {
    switch (vr[k]) {
      case 1: v[k] = t->inflow; break;
      case 2: v[k] = t->level; break;
      case 3: v[k] = t->gain; break;
      case 4: v[k] = t->drain; break;
      case 5: v[k] = t->level0; break;
      default: say(t, fmi3Error, "unknown Float64 value reference"); return fmi3Error;
    }
  }
  return fmi3OK;
}
EXPORT fmi3Status fmi3SetFloat64(fmi3Instance i, const fmi3ValueReference vr[], size_t n, const double v[], size_t nv) {
  Tank *t = (Tank *)i;
  if (nv != n) return fmi3Error;
  for (size_t k = 0; k < n; k++) {
    switch (vr[k]) {
      case 1: t->inflow = v[k]; break;
      case 3: t->gain = v[k]; break;
      case 4: t->drain = v[k]; break;
      case 5: t->level0 = v[k]; if (t->initializing) t->level = v[k]; break;
      default: say(t, fmi3Error, "this Float64 cannot be set"); return fmi3Error;
    }
  }
  return fmi3OK;
}
EXPORT fmi3Status fmi3GetInt32(fmi3Instance i, const fmi3ValueReference vr[], size_t n, int32_t v[], size_t nv) {
  Tank *t = (Tank *)i;
  for (size_t k = 0; k < n && k < nv; k++) {
    if (vr[k] == 6) v[k] = t->steps;
    else return fmi3Error;
  }
  return fmi3OK;
}
EXPORT fmi3Status fmi3GetBoolean(fmi3Instance i, const fmi3ValueReference vr[], size_t n, bool v[], size_t nv) {
  Tank *t = (Tank *)i;
  for (size_t k = 0; k < n && k < nv; k++) {
    if (vr[k] == 7) v[k] = t->level > t->alarmAt;
    else return fmi3Error;
  }
  return fmi3OK;
}
EXPORT fmi3Status fmi3GetUInt8(fmi3Instance i, const fmi3ValueReference vr[], size_t n, uint8_t v[], size_t nv) {
  Tank *t = (Tank *)i;
  for (size_t k = 0; k < n && k < nv; k++) {
    if (vr[k] == 9) v[k] = t->alarmAt;
    else return fmi3Error;
  }
  return fmi3OK;
}
EXPORT fmi3Status fmi3SetUInt8(fmi3Instance i, const fmi3ValueReference vr[], size_t n, const uint8_t v[], size_t nv) {
  Tank *t = (Tank *)i;
  for (size_t k = 0; k < n && k < nv; k++) {
    if (vr[k] == 9) t->alarmAt = v[k];
    else return fmi3Error;
  }
  return fmi3OK;
}

/* The other getters and setters exist (every FMI 3.0 FMU exports them all) and refuse. */
#define REFUSE(T, CT)                                                                                                      \
  EXPORT fmi3Status fmi3Get##T(fmi3Instance i, const fmi3ValueReference vr[], size_t n, CT v[], size_t nv) {             \
    (void)vr; (void)n; (void)v; (void)nv; say((Tank *)i, fmi3Error, "no such variable"); return fmi3Error;               \
  }                                                                                                                        \
  EXPORT fmi3Status fmi3Set##T(fmi3Instance i, const fmi3ValueReference vr[], size_t n, const CT v[], size_t nv) {       \
    (void)vr; (void)n; (void)v; (void)nv; say((Tank *)i, fmi3Error, "no such variable"); return fmi3Error;               \
  }
REFUSE(Float32, float)
REFUSE(Int8, int8_t)
REFUSE(Int16, int16_t)
REFUSE(UInt16, uint16_t)
REFUSE(UInt32, uint32_t)
REFUSE(Int64, int64_t)
REFUSE(UInt64, uint64_t)
EXPORT fmi3Status fmi3SetInt32(fmi3Instance i, const fmi3ValueReference vr[], size_t n, const int32_t v[], size_t nv) {
  (void)vr; (void)n; (void)v; (void)nv; say((Tank *)i, fmi3Error, "no Int32 can be set"); return fmi3Error;
}
EXPORT fmi3Status fmi3SetBoolean(fmi3Instance i, const fmi3ValueReference vr[], size_t n, const bool v[], size_t nv) {
  (void)vr; (void)n; (void)v; (void)nv; say((Tank *)i, fmi3Error, "no Boolean can be set"); return fmi3Error;
}

EXPORT fmi3Status fmi3DoStep(fmi3Instance i, double t0, double h, bool noSetPrior, bool *eventHandlingNeeded, bool *terminateSimulation, bool *earlyReturn,
                             double *lastSuccessfulTime) {
  Tank *t = (Tank *)i;
  (void)noSetPrior;
  *eventHandlingNeeded = false; *terminateSimulation = false; *earlyReturn = false; *lastSuccessfulTime = t->time;
  if (fabs(t0 - t->time) > 1e-9 * (1 + fabs(t0))) { say(t, fmi3Error, "doStep from the wrong time"); return fmi3Error; }
  if (t->inflow < 0) { say(t, fmi3Error, "negative inflow"); return fmi3Error; }
  if (t->drain == 0) t->level += t->gain * t->inflow * h;
  else {
    double e = exp(-t->drain * h);
    t->level = t->level * e + (t->gain * t->inflow / t->drain) * (1 - e);
  }
  t->time = t0 + h;
  t->steps++;
  *lastSuccessfulTime = t->time;
  return fmi3OK;
}

EXPORT fmi3Status fmi3GetFMUState(fmi3Instance i, fmi3FMUState *s) {
  Tank *copy = (Tank *)malloc(sizeof(Tank));
  if (!copy) return fmi3Error;
  memcpy(copy, i, sizeof(Tank));
  *s = copy;
  return fmi3OK;
}
EXPORT fmi3Status fmi3SetFMUState(fmi3Instance i, fmi3FMUState s) {
  if (!s) return fmi3Error;
  memcpy(i, s, sizeof(Tank));
  return fmi3OK;
}
EXPORT fmi3Status fmi3FreeFMUState(fmi3Instance i, fmi3FMUState *s) {
  (void)i;
  if (s && *s) { free(*s); *s = NULL; }
  return fmi3OK;
}
