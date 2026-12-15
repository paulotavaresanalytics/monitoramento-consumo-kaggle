import type { QuotaSnapshot, SessionLimits } from './types';

/**
 * As rotas do Kaggle são internas e mudam sem aviso. Estas conferências pegam o sintoma mais
 * comum (campos que sumiram e viraram zero/vazio) para a extensão avisar em vez de mostrar 0.
 */
export interface HealthWarning {
  route: string;
  message: string;
}

export function checkHealth(
  quota: QuotaSnapshot | undefined,
  limits: SessionLimits | undefined,
): HealthWarning[] {
  const warnings: HealthWarning[] = [];
  if (
    quota &&
    (!quota.refreshAt || (quota.gpu.totalSeconds === 0 && quota.tpu.totalSeconds === 0))
  ) {
    warnings.push({
      route: 'kernels.KernelsService/GetAcceleratorQuotaStatistics',
      message: 'A resposta da cota veio sem os campos esperados (total ou reinício).',
    });
  }
  if (limits && Object.values(limits).every((value) => value === 0)) {
    warnings.push({
      route: 'kernels.KernelsService/ListKernelSessions',
      message: 'A lista de sessões veio sem os limites simultâneos.',
    });
  }
  return warnings;
}
