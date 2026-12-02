import { studentHasFixedSchedule } from '../public/modules/fixed-status.js';
import { localDateTime } from '../public/modules/ui.js';

// Fixed status is derived from the student's schedules at the time of reading.
export function presentState(state, now = new Date()) {
  const today = localDateTime(state.settings.timezone, now).date;
  return {
    ...state,
    students: state.students.map(student => ({
      ...student,
      isFixed: studentHasFixedSchedule(state, student.id, today),
    })),
  };
}
