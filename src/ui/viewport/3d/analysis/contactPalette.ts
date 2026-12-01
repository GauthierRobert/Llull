// Discrete colours of the contact status overlay (cstatus), by category value: 0 open, 1 sticking, 2 sliding, 3 closed (frictionless).

const CONTACT_STATUS_COLORS: readonly string[] = ['#7b8798', '#2fbf71', '#f5a524', '#4f9dde'];

export const contactStatusColor = (value: number): string => CONTACT_STATUS_COLORS[value] ?? '#7b8798';
