// The research microphone context runs at 16 kHz. Send 20 ms of mono PCM per message.
class ResearchMicrophone extends AudioWorkletProcessor {
  samples = new Int16Array(320);
  offset = 0;

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.samples[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples.buffer);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('research-mic', ResearchMicrophone);
