import {
  LONG_RUNNING_KINDS, WORKLOAD_KINDS, containerPath, containersOf, ensure, formatLabels, get, isObject,
  nameOf, namespaceOf, podLabels, podSpec, podSpecPath, podTemplatePath, selectorMatches,
} from './k8s.js';

const DOCS = 'https://kubernetes.io/docs';

// ---------------------------------------------------------------------------
// Helpers shared by several rules
// ---------------------------------------------------------------------------

export function imageTag(image) {
  if (typeof image !== 'string' || image.trim() === '') return { kind: 'missing' };
  if (image.includes('@')) return { kind: 'digest' };
  const lastSegment = image.slice(image.lastIndexOf('/') + 1);
  const colon = lastSegment.indexOf(':');
  if (colon === -1) return { kind: 'none' };
  const tag = lastSegment.slice(colon + 1);
  return tag === 'latest' ? { kind: 'latest' } : { kind: 'pinned', tag };
}

/** Parses a memory quantity (Ki, Mi, Gi, k, M, G or bytes) into bytes. Returns null if unknown. */
export function memoryToBytes(q) {
  if (typeof q === 'number') return q;
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T)?$/.exec(String(q || '').trim());
  if (!m) return null;
  const mult = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, k: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]] || 1;
  return Number(m[1]) * mult;
}

function suggestMemoryLimit(request) {
  const bytes = memoryToBytes(request);
  if (bytes === null) return request || '256Mi';
  const mi = Math.max(256, Math.ceil((bytes * 2) / 2 ** 20));
  return `${mi}Mi`;
}

const SECRET_NAME = /(pass(word)?|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|credentials?|access[_-]?key)/i;

function isValidBase64(value) {
  if (typeof value !== 'string') return false;
  const s = value.replace(/\s+/g, '');
  return s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}

function workloadsIn(ctx, namespace) {
  return ctx.resources.filter((r) => WORKLOAD_KINDS.has(r.obj.kind) && namespaceOf(r.obj) === namespace);
}

function findResource(ctx, kind, name, namespace) {
  return ctx.resources.find((r) => r.obj.kind === kind && nameOf(r.obj) === name && namespaceOf(r.obj) === namespace);
}

function workloadSelectorLabels(obj) {
  const ml = get(obj, ['spec', 'selector', 'matchLabels']);
  if (obj.kind !== 'Pod' && isObject(ml) && Object.keys(ml).length > 0) return ml;
  return podLabels(obj);
}

function containerPortsOf(obj) {
  const numbers = [];
  const names = [];
  containersOf(obj).forEach(({ container }) => {
    (Array.isArray(container.ports) ? container.ports : []).forEach((p) => {
      if (!isObject(p)) return;
      if (p.containerPort !== undefined) numbers.push(Number(p.containerPort));
      if (p.name) names.push(String(p.name));
    });
  });
  return { numbers, names };
}

function firstContainerPort(container) {
  const p = (Array.isArray(container.ports) ? container.ports : []).find((x) => isObject(x) && x.containerPort !== undefined);
  return p ? Number(p.containerPort) : null;
}

/** Ingress backends in both networking.k8s.io/v1 and the removed v1beta1 shape. */
export function ingressBackends(obj) {
  const out = [];
  const read = (backend, path) => {
    if (!isObject(backend)) return;
    if (isObject(backend.service)) {
      const port = isObject(backend.service.port) ? backend.service.port : {};
      out.push({ service: backend.service.name, portNumber: port.number, portName: port.name, path, shape: 'v1' });
    } else if (backend.serviceName) {
      const sp = backend.servicePort;
      out.push({
        service: backend.serviceName,
        portNumber: typeof sp === 'number' ? sp : undefined,
        portName: typeof sp === 'string' ? sp : undefined,
        path,
        shape: 'v1beta1',
      });
    }
  };
  read(get(obj, ['spec', 'defaultBackend']), ['spec', 'defaultBackend']);
  read(get(obj, ['spec', 'backend']), ['spec', 'backend']);
  (get(obj, ['spec', 'rules'], []) || []).forEach((rule, ri) => {
    (get(rule, ['http', 'paths'], []) || []).forEach((p, pi) => {
      read(isObject(p) ? p.backend : null, ['spec', 'rules', ri, 'http', 'paths', pi, 'backend']);
    });
  });
  return out;
}

function hpaUsesCpu(hpa) {
  if (get(hpa, ['spec', 'targetCPUUtilizationPercentage']) !== undefined) return true;
  const metrics = get(hpa, ['spec', 'metrics']);
  if (!Array.isArray(metrics) || metrics.length === 0) return true; // default policy is 80% CPU
  return metrics.some((m) => isObject(m) && m.type === 'Resource' && get(m, ['resource', 'name']) === 'cpu');
}

function hpaTarget(ctx, hpa) {
  const ref = get(hpa, ['spec', 'scaleTargetRef'], {});
  return findResource(ctx, ref.kind, ref.name, namespaceOf(hpa));
}

const DEPRECATED_APIS = {
  Deployment: { old: ['extensions/v1beta1', 'apps/v1beta1', 'apps/v1beta2'], now: 'apps/v1', removed: '1.16', autoFix: true },
  DaemonSet: { old: ['extensions/v1beta1', 'apps/v1beta2'], now: 'apps/v1', removed: '1.16', autoFix: true },
  ReplicaSet: { old: ['extensions/v1beta1', 'apps/v1beta1', 'apps/v1beta2'], now: 'apps/v1', removed: '1.16', autoFix: true },
  StatefulSet: { old: ['apps/v1beta1', 'apps/v1beta2'], now: 'apps/v1', removed: '1.16', autoFix: true },
  Ingress: { old: ['extensions/v1beta1', 'networking.k8s.io/v1beta1'], now: 'networking.k8s.io/v1', removed: '1.22', autoFix: false },
  CronJob: { old: ['batch/v1beta1', 'batch/v2alpha1'], now: 'batch/v1', removed: '1.25', autoFix: true },
  PodDisruptionBudget: { old: ['policy/v1beta1'], now: 'policy/v1', removed: '1.25', autoFix: true },
  HorizontalPodAutoscaler: { old: ['autoscaling/v2beta1', 'autoscaling/v2beta2'], now: 'autoscaling/v2', removed: '1.26', autoFix: false },
};

const APPS_KINDS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet']);

function addSelectorFromTemplate(obj) {
  const t = podTemplatePath(obj.kind);
  const meta = ensure(obj, [...t, 'metadata']);
  if (!isObject(meta.labels) || Object.keys(meta.labels).length === 0) meta.labels = { app: nameOf(obj) };
  ensure(obj, ['spec', 'selector']).matchLabels = { ...meta.labels };
}

// ---------------------------------------------------------------------------
// Rules
// Each rule: { id, severity, category, title, why, docs, scope, check, fix? }
//   scope 'container': check(container, resource, ctx, info) -> [{ message, path, data }]
//   scope 'resource':  check(resource, ctx) -> [...]
// fix(obj, data, ctx) mutates a freshly parsed object (ctx.resources holds all of them).
// ---------------------------------------------------------------------------

export const RULES = [
  // ----- Syntax-level problems the API server would reject -----
  {
    id: 'missing-name',
    severity: 'error',
    category: 'Correctness',
    title: 'Resource has no name',
    why: 'Every object needs metadata.name (or metadata.generateName). The API server rejects objects without one.',
    docs: `${DOCS}/concepts/overview/working-with-objects/names/`,
    scope: 'resource',
    check(res) {
      const meta = res.obj.metadata;
      if (isObject(meta) && (meta.name || meta.generateName)) return [];
      return [{ message: `This ${res.obj.kind} has no metadata.name.`, path: ['metadata', 'name'] }];
    },
  },
  {
    id: 'deprecated-api',
    severity: 'error',
    category: 'Correctness',
    title: 'Removed API version',
    why: 'Kubernetes removes beta API versions over time. Manifests that use them fail on current clusters with “no matches for kind”. Tutorials written before 2020 often still use them.',
    docs: `${DOCS}/reference/using-api/deprecation-guide/`,
    scope: 'resource',
    check(res) {
      const rule = DEPRECATED_APIS[res.obj.kind];
      if (!rule || !rule.old.includes(res.obj.apiVersion)) return [];
      return [{
        message: `${res.obj.kind} ${res.obj.apiVersion} was removed in Kubernetes ${rule.removed}. Use ${rule.now}${rule.autoFix ? '' : ' (the schema also changed, so this one needs a manual rewrite)'}.`,
        path: ['apiVersion'],
        data: { now: rule.now },
        fixable: rule.autoFix,
      }];
    },
    fix(obj, data) {
      obj.apiVersion = data.now;
      if (APPS_KINDS.has(obj.kind) && !isObject(get(obj, ['spec', 'selector']))) addSelectorFromTemplate(obj);
    },
    fixLabel: 'Upgrade apiVersion',
  },
  {
    id: 'missing-selector',
    severity: 'error',
    category: 'Correctness',
    title: 'Missing spec.selector',
    why: 'In apps/v1 the selector is required. It tells the controller which Pods it owns, and it must match the Pod template labels.',
    docs: `${DOCS}/concepts/workloads/controllers/deployment/#selector`,
    scope: 'resource',
    check(res) {
      const o = res.obj;
      if (!APPS_KINDS.has(o.kind) || o.apiVersion !== 'apps/v1') return [];
      if (isObject(get(o, ['spec', 'selector']))) return [];
      return [{ message: `${o.kind} “${nameOf(o)}” has no spec.selector, so the API server will reject it.`, path: ['spec', 'selector'] }];
    },
    fix(obj) { addSelectorFromTemplate(obj); },
    fixLabel: 'Add selector from Pod labels',
  },
  {
    id: 'selector-label-mismatch',
    severity: 'error',
    category: 'Correctness',
    title: 'Selector does not match Pod labels',
    why: 'A Deployment only manages Pods whose labels match spec.selector.matchLabels. If the template labels differ, the API server rejects the object (“selector does not match template labels”).',
    docs: `${DOCS}/concepts/overview/working-with-objects/labels/`,
    scope: 'resource',
    check(res) {
      const o = res.obj;
      if (!APPS_KINDS.has(o.kind)) return [];
      const ml = get(o, ['spec', 'selector', 'matchLabels']);
      if (!isObject(ml) || Object.keys(ml).length === 0) return [];
      const labels = podLabels(o);
      if (selectorMatches(ml, labels)) return [];
      return [{
        message: `Selector ${formatLabels(ml)} does not match Pod template labels ${formatLabels(labels)}.`,
        path: [...podTemplatePath(o.kind), 'metadata', 'labels'],
      }];
    },
    fix(obj) {
      const meta = ensure(obj, [...podTemplatePath(obj.kind), 'metadata']);
      meta.labels = { ...(isObject(meta.labels) ? meta.labels : {}), ...get(obj, ['spec', 'selector', 'matchLabels']) };
    },
    fixLabel: 'Copy selector labels onto Pods',
  },
  {
    id: 'missing-image',
    severity: 'error',
    category: 'Correctness',
    title: 'Container has no image',
    why: 'Each container must say which container image to run.',
    docs: `${DOCS}/concepts/containers/images/`,
    scope: 'container',
    includeInit: true,
    check(c, res, ctx, info) {
      if (imageTag(c.image).kind !== 'missing') return [];
      return [{ message: `Container “${c.name || info.index}” has no image.`, path: [...info.path, 'image'] }];
    },
  },
  {
    id: 'invalid-base64-secret',
    severity: 'error',
    category: 'Correctness',
    title: 'Secret data is not base64',
    why: 'Values under a Secret’s data: field must be base64-encoded. Plain text there is rejected. Use stringData: for plain values and Kubernetes encodes them for you.',
    docs: `${DOCS}/concepts/configuration/secret/#editing-a-secret`,
    scope: 'resource',
    check(res) {
      const o = res.obj;
      if (o.kind !== 'Secret' || !isObject(o.data)) return [];
      const bad = Object.entries(o.data).filter(([, v]) => !isValidBase64(String(v)));
      if (bad.length === 0) return [];
      return [{
        message: `Secret “${nameOf(o)}” has ${bad.length === 1 ? 'a value' : `${bad.length} values`} under data: that ${bad.length === 1 ? 'is' : 'are'} not base64 (${bad.map(([k]) => k).join(', ')}).`,
        path: ['data'],
        data: { keys: bad.map(([k]) => k) },
      }];
    },
    fix(obj, data) {
      obj.stringData = isObject(obj.stringData) ? obj.stringData : {};
      data.keys.forEach((k) => { obj.stringData[k] = String(obj.data[k]); delete obj.data[k]; });
      if (Object.keys(obj.data).length === 0) delete obj.data;
    },
    fixLabel: 'Move values to stringData',
  },

  // ----- Networking: does traffic actually reach the Pods? -----
  {
    id: 'service-selects-nothing',
    severity: 'error',
    category: 'Networking',
    title: 'Service routes to no Pods',
    why: 'A Service sends traffic to Pods whose labels match its selector. One typo in a label means the Service has zero endpoints and every request fails, with no error at deploy time.',
    docs: `${DOCS}/concepts/services-networking/service/#defining-a-service`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'Service' || get(o, ['spec', 'type']) === 'ExternalName') return [];
      const selector = get(o, ['spec', 'selector']);
      if (!isObject(selector) || Object.keys(selector).length === 0) return [];
      const workloads = workloadsIn(ctx, namespaceOf(o));
      if (workloads.length === 0) return [];
      if (workloads.some((w) => selectorMatches(selector, podLabels(w.obj)))) return [];
      // Suggest the workload whose labels look most like the selector.
      const score = (w) => {
        const labels = podLabels(w.obj);
        return Object.keys(selector).reduce((s, k) => s + (k in labels ? 1 : 0) + (String(labels[k]) === String(selector[k]) ? 2 : 0), 0);
      };
      const best = [...workloads].sort((a, b) => score(b) - score(a))[0];
      const target = workloadSelectorLabels(best.obj);
      return [{
        message: `Service “${nameOf(o)}” selects ${formatLabels(selector)}, but no Pod in this file has those labels. ${best.obj.kind} “${nameOf(best.obj)}” labels its Pods ${formatLabels(podLabels(best.obj))}.`,
        path: ['spec', 'selector'],
        data: { labels: target, workload: nameOf(best.obj) },
        fixable: Object.keys(target).length > 0,
      }];
    },
    fix(obj, data) { obj.spec.selector = { ...data.labels }; },
    fixLabel: 'Point selector at the matching Pods',
  },
  {
    id: 'service-target-port',
    severity: 'warning',
    category: 'Networking',
    title: 'Service targetPort is not a container port',
    why: 'targetPort is the port on the Pod that receives traffic. If nothing listens there, connections are refused even though the Service looks healthy. When targetPort is omitted it defaults to port.',
    docs: `${DOCS}/concepts/services-networking/service/#field-spec-ports`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'Service') return [];
      const selector = get(o, ['spec', 'selector']);
      if (!isObject(selector) || Object.keys(selector).length === 0) return [];
      const matched = workloadsIn(ctx, namespaceOf(o)).filter((w) => selectorMatches(selector, podLabels(w.obj)));
      if (matched.length === 0) return [];
      const ports = { numbers: [], names: [] };
      matched.forEach((w) => { const p = containerPortsOf(w.obj); ports.numbers.push(...p.numbers); ports.names.push(...p.names); });
      if (ports.numbers.length === 0) return [];
      const unique = [...new Set(ports.numbers)];
      const out = [];
      (get(o, ['spec', 'ports'], []) || []).forEach((p, i) => {
        if (!isObject(p)) return;
        const target = p.targetPort !== undefined ? p.targetPort : p.port;
        const named = typeof target === 'string' && !/^\d+$/.test(target);
        const ok = named ? ports.names.includes(target) : unique.includes(Number(target));
        if (ok) return;
        out.push({
          message: `Port ${p.port} forwards to ${named ? `named port “${target}”` : `targetPort ${target}`}, but the Pods only declare ${unique.join(', ')}.`,
          path: ['spec', 'ports', i, 'targetPort'],
          data: { i, port: unique[0] },
          fixable: unique.length === 1,
          severity: named ? 'error' : undefined,
        });
      });
      return out;
    },
    fix(obj, data) { obj.spec.ports[data.i].targetPort = data.port; },
    fixLabel: 'Use the container’s port',
  },
  {
    id: 'ingress-path-type',
    severity: 'error',
    category: 'Networking',
    title: 'Ingress path has no pathType',
    why: 'In networking.k8s.io/v1 every path must say how it is matched: Prefix, Exact or ImplementationSpecific. Without it the Ingress is rejected.',
    docs: `${DOCS}/concepts/services-networking/ingress/#path-types`,
    scope: 'resource',
    check(res) {
      const o = res.obj;
      if (o.kind !== 'Ingress' || o.apiVersion !== 'networking.k8s.io/v1') return [];
      const out = [];
      (get(o, ['spec', 'rules'], []) || []).forEach((rule, ri) => {
        (get(rule, ['http', 'paths'], []) || []).forEach((p, pi) => {
          if (isObject(p) && !p.pathType) {
            out.push({ message: `Path “${p.path || '/'}” has no pathType.`, path: ['spec', 'rules', ri, 'http', 'paths', pi, 'pathType'], data: { ri, pi } });
          }
        });
      });
      return out;
    },
    fix(obj, data) {
      // Rebuild the entry so pathType sits right after path, where people expect it.
      const paths = obj.spec.rules[data.ri].http.paths;
      const entry = paths[data.pi];
      const rebuilt = 'path' in entry ? {} : { pathType: 'Prefix' };
      Object.keys(entry).forEach((k) => { rebuilt[k] = entry[k]; if (k === 'path') rebuilt.pathType = 'Prefix'; });
      paths[data.pi] = rebuilt;
    },
    fixLabel: 'Set pathType: Prefix',
  },
  {
    id: 'ingress-backend',
    severity: 'error',
    category: 'Networking',
    title: 'Ingress points at the wrong Service port',
    why: 'An Ingress forwards to a Service by name and port. The port must be one the Service exposes (its port, not the container’s targetPort), otherwise the controller returns 503.',
    docs: `${DOCS}/concepts/services-networking/ingress/#the-ingress-resource`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'Ingress') return [];
      const out = [];
      ingressBackends(o).forEach((b) => {
        const svc = findResource(ctx, 'Service', b.service, namespaceOf(o));
        if (!svc) {
          out.push({
            message: `Backend Service “${b.service}” is not defined in this file. Make sure it exists in namespace “${namespaceOf(o)}”.`,
            path: b.path,
            severity: 'warning',
            title: 'Ingress backend Service not found',
          });
          return;
        }
        const svcPorts = (get(svc.obj, ['spec', 'ports'], []) || []).filter(isObject);
        const ok = b.portName !== undefined
          ? svcPorts.some((p) => p.name === b.portName)
          : svcPorts.some((p) => Number(p.port) === Number(b.portNumber));
        if (ok || svcPorts.length === 0) return;
        out.push({
          message: `Ingress sends traffic to “${b.service}” on port ${b.portName || b.portNumber}, but that Service exposes ${svcPorts.map((p) => p.port).join(', ')}.`,
          path: b.path,
          data: { path: b.path, port: Number(svcPorts[0].port) },
          fixable: svcPorts.length === 1 && b.shape === 'v1',
        });
      });
      return out;
    },
    fix(obj, data) {
      const backend = get(obj, data.path);
      backend.service.port = { number: data.port };
    },
    fixLabel: 'Use the Service’s port',
  },
  {
    id: 'hpa-target-missing',
    severity: 'warning',
    category: 'Scaling',
    title: 'Autoscaler target not found',
    why: 'scaleTargetRef must name an existing Deployment or StatefulSet in the same namespace, with the exact kind and name.',
    docs: `${DOCS}/tasks/run-application/horizontal-pod-autoscale/`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'HorizontalPodAutoscaler' || hpaTarget(ctx, o)) return [];
      const ref = get(o, ['spec', 'scaleTargetRef'], {});
      return [{ message: `scaleTargetRef points at ${ref.kind || '?'} “${ref.name || '?'}”, which is not in this file.`, path: ['spec', 'scaleTargetRef'] }];
    },
  },
  {
    id: 'hpa-needs-cpu-requests',
    severity: 'error',
    category: 'Scaling',
    title: 'Autoscaler cannot read CPU usage',
    why: 'CPU utilization is measured as a percentage of the container’s CPU request. Without requests.cpu the HPA reports <unknown> and never scales.',
    docs: `${DOCS}/tasks/run-application/horizontal-pod-autoscale/#how-does-a-horizontalpodautoscaler-work`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'HorizontalPodAutoscaler' || !hpaUsesCpu(o)) return [];
      const target = hpaTarget(ctx, o);
      if (!target) return [];
      const missing = containersOf(target.obj).filter(({ container }) => get(container, ['resources', 'requests', 'cpu']) === undefined);
      if (missing.length === 0) return [];
      return [{
        message: `HPA “${nameOf(o)}” scales on CPU, but ${target.obj.kind} “${nameOf(target.obj)}” has no CPU request on ${missing.map((m) => `“${m.container.name}”`).join(', ')}.`,
        path: ['spec', 'scaleTargetRef'],
        data: { kind: target.obj.kind, name: nameOf(target.obj), namespace: namespaceOf(target.obj) },
      }];
    },
    fix(obj, data, ctx) {
      const target = findResource(ctx, data.kind, data.name, data.namespace);
      containersOf(target.obj).forEach(({ container }) => {
        const req = ensure(container, ['resources', 'requests']);
        if (req.cpu === undefined) req.cpu = '100m';
      });
    },
    fixLabel: 'Add CPU requests to the target',
  },

  // ----- Security -----
  {
    id: 'plaintext-secret-env',
    severity: 'error',
    category: 'Security',
    title: 'Password in plain text',
    why: 'Anything in a manifest ends up in Git history, CI logs and `kubectl describe`. Credentials belong in a Secret that the container reads through secretKeyRef.',
    docs: `${DOCS}/concepts/configuration/secret/#using-secrets-as-environment-variables`,
    scope: 'container',
    includeInit: true,
    check(c, res, ctx, info) {
      const env = Array.isArray(c.env) ? c.env : [];
      return env.flatMap((e, i) => (isObject(e) && typeof e.name === 'string' && SECRET_NAME.test(e.name) && e.value !== undefined && e.value !== ''
        ? [{
          message: `Environment variable ${e.name} in “${c.name}” holds its value directly in the manifest.`,
          path: [...info.path, 'env', i],
          data: { path: [...info.path, 'env', i], secret: `${nameOf(res.obj)}-secrets`, key: e.name.toLowerCase().replace(/_/g, '-') },
        }]
        : []));
    },
    fix(obj, data) {
      const env = get(obj, data.path.slice(0, -1));
      const item = env[data.path[data.path.length - 1]];
      env[data.path[data.path.length - 1]] = { name: item.name, valueFrom: { secretKeyRef: { name: data.secret, key: data.key } } };
    },
    fixLabel: 'Read it from a Secret',
    fixNote: (d) => `Then create the Secret once, outside Git: kubectl create secret generic ${d.secret} --from-literal=${d.key}=…`,
  },
  {
    id: 'privileged',
    severity: 'error',
    category: 'Security',
    title: 'Privileged container',
    why: 'A privileged container has almost the same access as root on the node: it can read every other container’s data and escape the sandbox. Very few workloads need it.',
    docs: `${DOCS}/concepts/security/pod-security-standards/`,
    scope: 'container',
    includeInit: true,
    check(c, res, ctx, info) {
      return get(c, ['securityContext', 'privileged']) === true
        ? [{ message: `Container “${c.name}” runs privileged.`, path: [...info.path, 'securityContext', 'privileged'], data: { path: info.path } }]
        : [];
    },
    fix(obj, data) { get(obj, data.path).securityContext.privileged = false; },
    fixLabel: 'Set privileged: false',
  },
  {
    id: 'host-network',
    severity: 'warning',
    category: 'Security',
    title: 'Pod shares the node’s network',
    why: 'hostNetwork: true puts the Pod directly on the node’s network stack. It can see other traffic and its ports collide with the node’s ports.',
    docs: `${DOCS}/concepts/security/pod-security-standards/`,
    scope: 'resource',
    check(res) {
      const spec = podSpec(res.obj);
      return spec && spec.hostNetwork === true
        ? [{ message: `${res.obj.kind} “${nameOf(res.obj)}” uses hostNetwork.`, path: [...podSpecPath(res.obj.kind), 'hostNetwork'] }]
        : [];
    },
    fix(obj) { delete podSpec(obj).hostNetwork; },
    fixLabel: 'Remove hostNetwork',
  },
  {
    id: 'host-path',
    severity: 'warning',
    category: 'Security',
    title: 'Mounts a folder from the node',
    why: 'hostPath volumes expose the node’s filesystem to the container. Use a PersistentVolumeClaim, ConfigMap or emptyDir instead.',
    docs: `${DOCS}/concepts/storage/volumes/#hostpath`,
    scope: 'resource',
    check(res) {
      const spec = podSpec(res.obj);
      if (!spec || !Array.isArray(spec.volumes)) return [];
      return spec.volumes.flatMap((v, i) => (isObject(v) && isObject(v.hostPath)
        ? [{ message: `Volume “${v.name}” mounts ${v.hostPath.path} from the node.`, path: [...podSpecPath(res.obj.kind), 'volumes', i] }]
        : []));
    },
  },
  {
    id: 'run-as-root',
    severity: 'warning',
    category: 'Security',
    title: 'May run as root',
    why: 'Most images run as root unless told otherwise. runAsNonRoot: true makes Kubernetes refuse to start the container as root. Pick an image built for it, such as nginxinc/nginx-unprivileged.',
    docs: `${DOCS}/tasks/configure-pod-container/security-context/`,
    scope: 'container',
    check(c, res, ctx, info) {
      if (get(podSpec(res.obj), ['securityContext', 'runAsNonRoot']) === true) return [];
      if (get(c, ['securityContext', 'runAsNonRoot']) === true) return [];
      return [{ message: `Container “${c.name}” does not set runAsNonRoot.`, path: [...info.path, 'securityContext'], data: { path: info.path } }];
    },
    fix(obj, data) { ensure(get(obj, data.path), ['securityContext']).runAsNonRoot = true; },
    fixLabel: 'Set runAsNonRoot: true',
    fixNote: () => 'Check that the image supports a non-root user.',
  },
  {
    id: 'privilege-escalation',
    severity: 'info',
    category: 'Security',
    title: 'Privilege escalation not disabled',
    why: 'allowPrivilegeEscalation: false stops a process from gaining more rights than its parent (for example through setuid binaries). It is required by the “restricted” Pod Security Standard.',
    docs: `${DOCS}/concepts/security/pod-security-standards/`,
    scope: 'container',
    check(c, res, ctx, info) {
      return get(c, ['securityContext', 'allowPrivilegeEscalation']) === false
        ? []
        : [{ message: `Container “${c.name}” does not set allowPrivilegeEscalation: false.`, path: [...info.path, 'securityContext'], data: { path: info.path } }];
    },
    fix(obj, data) { ensure(get(obj, data.path), ['securityContext']).allowPrivilegeEscalation = false; },
    fixLabel: 'Set allowPrivilegeEscalation: false',
  },
  {
    id: 'secret-in-git',
    severity: 'info',
    category: 'Security',
    title: 'Secret values in a manifest',
    why: 'base64 is an encoding, not encryption: anyone who can read this file can read the value. Keep real Secrets out of Git, or use Sealed Secrets / External Secrets.',
    docs: `${DOCS}/concepts/security/secrets-good-practices/`,
    scope: 'resource',
    check(res) {
      const o = res.obj;
      if (o.kind !== 'Secret') return [];
      const n = Object.keys(isObject(o.data) ? o.data : {}).length + Object.keys(isObject(o.stringData) ? o.stringData : {}).length;
      return n > 0 ? [{ message: `Secret “${nameOf(o)}” contains ${n} value${n === 1 ? '' : 's'} that anyone with this file can decode.`, path: ['data'] }] : [];
    },
  },

  // ----- Reliability -----
  {
    id: 'image-tag',
    severity: 'warning',
    category: 'Reliability',
    title: 'Image tag is not pinned',
    why: '“latest” (or no tag) means a different image may be pulled on every restart, so two Pods of the same Deployment can run different code and rollbacks do nothing. Pin a version like nginx:1.27.',
    docs: `${DOCS}/concepts/containers/images/#image-names`,
    scope: 'container',
    includeInit: true,
    check(c, res, ctx, info) {
      const t = imageTag(c.image);
      if (t.kind !== 'latest' && t.kind !== 'none') return [];
      return [{ message: `Container “${c.name}” uses ${c.image}${t.kind === 'none' ? ' (no tag means :latest)' : ''}.`, path: [...info.path, 'image'] }];
    },
  },
  {
    id: 'missing-requests',
    severity: 'warning',
    category: 'Reliability',
    title: 'No resource requests',
    why: 'Requests tell the scheduler how much CPU and memory a container needs. Without them Pods are packed onto full nodes and are the first to be evicted.',
    docs: `${DOCS}/concepts/configuration/manage-resources-containers/`,
    scope: 'container',
    check(c, res, ctx, info) {
      const req = get(c, ['resources', 'requests'], {});
      const missing = ['cpu', 'memory'].filter((k) => !isObject(req) || req[k] === undefined);
      if (missing.length === 0) return [];
      return [{ message: `Container “${c.name}” has no ${missing.join(' or ')} request.`, path: [...info.path, 'resources', 'requests'], data: { path: info.path } }];
    },
    fix(obj, data) {
      const req = ensure(get(obj, data.path), ['resources', 'requests']);
      if (req.cpu === undefined) req.cpu = '100m';
      if (req.memory === undefined) req.memory = '128Mi';
    },
    fixLabel: 'Add starter requests (100m CPU, 128Mi)',
    fixNote: () => 'These are starting values. Measure real usage with kubectl top pod and adjust.',
  },
  {
    id: 'missing-memory-limit',
    severity: 'warning',
    category: 'Reliability',
    title: 'No memory limit',
    why: 'Without a memory limit one leaking container can use all the memory on a node and get other Pods killed. With a limit, only the leaking container restarts.',
    docs: `${DOCS}/concepts/configuration/manage-resources-containers/#requests-and-limits`,
    scope: 'container',
    check(c, res, ctx, info) {
      if (get(c, ['resources', 'limits', 'memory']) !== undefined) return [];
      return [{ message: `Container “${c.name}” has no memory limit.`, path: [...info.path, 'resources', 'limits'], data: { path: info.path } }];
    },
    fix(obj, data) {
      const c = get(obj, data.path);
      const request = get(c, ['resources', 'requests', 'memory']);
      ensure(c, ['resources', 'limits']).memory = suggestMemoryLimit(request);
    },
    fixLabel: 'Add a memory limit',
  },
  {
    id: 'missing-readiness-probe',
    severity: 'warning',
    category: 'Reliability',
    title: 'No readiness probe',
    why: 'Without a readiness probe a Pod receives traffic as soon as the process starts, before the app is ready. During every rollout some users get errors.',
    docs: `${DOCS}/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/`,
    scope: 'container',
    check(c, res, ctx, info) {
      if (!LONG_RUNNING_KINDS.has(res.obj.kind) || isObject(c.readinessProbe)) return [];
      const port = firstContainerPort(c);
      return [{ message: `Container “${c.name}” has no readinessProbe.`, path: [...info.path, 'readinessProbe'], data: { path: info.path, port }, fixable: port !== null }];
    },
    fix(obj, data) { get(obj, data.path).readinessProbe = { tcpSocket: { port: data.port }, initialDelaySeconds: 5, periodSeconds: 10 }; },
    fixLabel: 'Add a TCP readiness probe',
    fixNote: () => 'An HTTP probe on a /healthz endpoint is even better if your app has one.',
  },
  {
    id: 'missing-liveness-probe',
    severity: 'info',
    category: 'Reliability',
    title: 'No liveness probe',
    why: 'A liveness probe lets Kubernetes restart a container that is stuck (deadlocked, hung) instead of leaving it broken.',
    docs: `${DOCS}/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/`,
    scope: 'container',
    check(c, res, ctx, info) {
      if (!LONG_RUNNING_KINDS.has(res.obj.kind) || isObject(c.livenessProbe)) return [];
      const port = firstContainerPort(c);
      return [{ message: `Container “${c.name}” has no livenessProbe.`, path: [...info.path, 'livenessProbe'], data: { path: info.path, port }, fixable: port !== null }];
    },
    fix(obj, data) { get(obj, data.path).livenessProbe = { tcpSocket: { port: data.port }, initialDelaySeconds: 15, periodSeconds: 20 }; },
    fixLabel: 'Add a TCP liveness probe',
  },
  {
    id: 'single-replica',
    severity: 'info',
    category: 'Reliability',
    title: 'Only one replica',
    why: 'With a single Pod, any node drain, crash or rollout means downtime. Two or more replicas keep the app up while one is replaced.',
    docs: `${DOCS}/concepts/workloads/controllers/deployment/#replicas`,
    scope: 'resource',
    check(res, ctx) {
      const o = res.obj;
      if (o.kind !== 'Deployment' && o.kind !== 'StatefulSet') return [];
      const replicas = get(o, ['spec', 'replicas']);
      if (replicas !== undefined && Number(replicas) !== 1) return [];
      const scaled = ctx.resources.some((r) => r.obj.kind === 'HorizontalPodAutoscaler' && hpaTarget(ctx, r.obj) === res);
      if (scaled) return [];
      return [{ message: `${o.kind} “${nameOf(o)}” runs ${replicas === undefined ? 'the default of 1 replica' : '1 replica'}.`, path: ['spec', 'replicas'] }];
    },
    fix(obj) { ensure(obj, ['spec']).replicas = 2; },
    fixLabel: 'Run 2 replicas',
  },
  {
    id: 'missing-reference',
    severity: 'info',
    category: 'Correctness',
    title: 'Refers to something not in this file',
    why: 'The Pod will stay in CreateContainerConfigError or ContainerCreating until this ConfigMap, Secret or volume claim exists. That is fine if you create it separately; just make sure you do.',
    docs: `${DOCS}/concepts/configuration/configmap/`,
    scope: 'resource',
    check(res, ctx) {
      const spec = podSpec(res.obj);
      if (!spec) return [];
      const ns = namespaceOf(res.obj);
      const refs = new Map();
      const add = (kind, name) => { if (name) refs.set(`${kind}/${name}`, { kind, name }); };
      containersOf(res.obj, { includeInit: true }).forEach(({ container }) => {
        (Array.isArray(container.env) ? container.env : []).forEach((e) => {
          add('ConfigMap', get(e, ['valueFrom', 'configMapKeyRef', 'name']));
          add('Secret', get(e, ['valueFrom', 'secretKeyRef', 'name']));
        });
        (Array.isArray(container.envFrom) ? container.envFrom : []).forEach((e) => {
          add('ConfigMap', get(e, ['configMapRef', 'name']));
          add('Secret', get(e, ['secretRef', 'name']));
        });
      });
      (Array.isArray(spec.volumes) ? spec.volumes : []).forEach((v) => {
        add('ConfigMap', get(v, ['configMap', 'name']));
        add('Secret', get(v, ['secret', 'secretName']));
        add('PersistentVolumeClaim', get(v, ['persistentVolumeClaim', 'claimName']));
      });
      return [...refs.values()]
        .filter((r) => !findResource(ctx, r.kind, r.name, ns))
        .map((r) => ({ message: `${res.obj.kind} “${nameOf(res.obj)}” uses ${r.kind} “${r.name}”, which is not defined in this file.`, path: [...podSpecPath(res.obj.kind)], id: `${r.kind}/${r.name}` }));
    },
  },
];

export const RULES_BY_ID = Object.fromEntries(RULES.map((r) => [r.id, r]));

export function containerInfos(obj) {
  return containersOf(obj, { includeInit: true }).map((c) => ({ ...c, path: containerPath(obj.kind, c.index, c.init) }));
}
