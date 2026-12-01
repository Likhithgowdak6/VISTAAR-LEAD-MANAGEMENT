/**
 * The time-saved estimate. Deliberately simple and fully visible: every assumption is an input the
 * visitor can change, and the result is a hypothetical, not a promise.
 */

export interface RoiInputs {
  leadsPerMonth: number;
  minutesPerLead: number;
  teamMembers: number;
  hourlyCostRupees: number;
  automationPercent: number;
  /** null when the compared plan has no published price: the saving is shown, the multiple is not. */
  subscriptionMonthlyPaise: number | null;
}

/** Working hours a person has in a month; savings cannot exceed the team's own time. */
export const HOURS_PER_PERSON_PER_MONTH = 160;

export function estimateRoi(input: RoiInputs) {
  const manualHours = (input.leadsPerMonth * input.minutesPerLead) / 60;
  const teamCapacity = input.teamMembers * HOURS_PER_PERSON_PER_MONTH;
  const uncapped = manualHours * (input.automationPercent / 100);
  const hoursSaved = Math.min(uncapped, teamCapacity);
  const monthlySavingsPaise = Math.round(hoursSaved * input.hourlyCostRupees * 100);
  const annualSavingsPaise = monthlySavingsPaise * 12;
  const subscription = input.subscriptionMonthlyPaise;
  const netMonthlyPaise = subscription === null ? null : monthlySavingsPaise - subscription;
  const returnMultiple = subscription !== null && subscription > 0 ? monthlySavingsPaise / subscription : null;
  return {
    manualHours,
    hoursSaved,
    capped: uncapped > teamCapacity,
    monthlySavingsPaise,
    annualSavingsPaise,
    netMonthlyPaise,
    returnMultiple,
  };
}
