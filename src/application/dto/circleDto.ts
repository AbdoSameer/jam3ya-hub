import type {
  Circle,
  CircleFrequency,
  CircleStatus,
  ReminderSettings,
} from '../../domain/entities/Circle';

export interface CircleDto {
  id: string;
  name: string;
  contributionAmount: number;
  frequency: CircleFrequency;
  startDate: string;
  status: CircleStatus;
  currentCycle: number;
  reminderSettings: ReminderSettings;
  createdAt: string;
  updatedAt: string;
}

export function toCircleDto(circle: Circle): CircleDto {
  return {
    id: circle.id,
    name: circle.name,
    contributionAmount: circle.contributionAmount.piasters,
    frequency: circle.frequency,
    startDate: circle.startDate.toISOString(),
    status: circle.status,
    currentCycle: circle.currentCycle,
    reminderSettings: {
      enabled: circle.reminderSettings.enabled,
      daysBeforeDue: circle.reminderSettings.daysBeforeDue,
    },
    createdAt: circle.createdAt.toISOString(),
    updatedAt: circle.updatedAt.toISOString(),
  };
}
