/**
 * The words that mean "no room left": Node's codes, git's two phrasings and the quota. One list, so
 * that a failed save and the History line say the same about the same message.
 */
export const DISK_FULL = /ENOSPC|no space left|out of disk ?space|disk quota|EDQUOT/i
