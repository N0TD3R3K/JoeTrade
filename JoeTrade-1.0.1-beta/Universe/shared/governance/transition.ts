/** Review calculations only. No policy approval or live restriction mutation. */
export function favorableFreezePreview(input: {
  sourceSchedule:"v1-unconverted"|"v2"; originalDecision:string; evidence:string;
  originalStart:number; originalDurationSeconds:number; protectedCreditSeconds:number; now:number;
}) {
 const {originalStart,originalDurationSeconds,protectedCreditSeconds,now}=input;
 if (!input.originalDecision.trim() || !input.evidence.trim() || ![originalStart,originalDurationSeconds,protectedCreditSeconds,now].every(Number.isSafeInteger) || originalStart<0 || now<originalStart || originalDurationSeconds<0 || protectedCreditSeconds<0 || protectedCreditSeconds>originalDurationSeconds) throw new RangeError("Original decision, schedule, dates and attributed time evidence are required.");
 const map:Record<number,number> = {259200:129600,604800:345600,864000:432000,1209600:604800,1814400:950400,2592000:1296000,5184000:2592000};
 const converted = input.sourceSchedule === "v2" ? originalDurationSeconds : map[originalDurationSeconds];
 if (converted === undefined) throw new RangeError("This old duration needs an explicit schedule review; no conversion is inferred.");
 const duration = Math.max(0,converted-(input.sourceSchedule === "v2" ? 0 : protectedCreditSeconds)),expiresAt=originalStart+duration;
 if (!Number.isSafeInteger(expiresAt)) throw new RangeError("Unsupported expiry.");
 return {originalStart,durationSeconds:duration,expiresAt,remainingSeconds:Math.max(0,expiresAt-now),alreadyConverted:input.sourceSchedule === "v2",liveChangeAuthorized:false as const};
}
