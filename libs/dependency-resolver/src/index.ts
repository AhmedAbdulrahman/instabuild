/**
 * @instabuild/dependency-resolver
 * Feature dependency resolution for Instabuild
 */

export {
  resolveDependencies,
  DONE_STATUSES,
  isDone,
  areDependenciesSatisfied,
  getBlockingDependencies,
  createFeatureMap,
  getBlockingDependenciesFromMap,
  wouldCreateCircularDependency,
  dependencyExists,
  getAncestors,
  formatAncestorContextForPrompt,
  type DependencyResolutionResult,
  type AncestorContext,
} from './resolver.js';
