// Civil Engineering Longitudinal Elevation & Grade Profile Chart (铁道纵断面设计图)

export class ElevationChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.line = null;
  }

  render(line) {
    this.line = line;
    const canvas = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, rect.width || 620);
    const h = Math.max(110, rect.height || 132);

    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!line || !line.stakes || line.stakes.length < 2) return;

    const stakes = line.stakes;
    const totalKm = Math.max(0.1, stakes[stakes.length - 1].distM / 1000);

    let minElev = -25;
    let maxElev = 160;
    for (const s of stakes) {
      if (s.terrainY < minElev) minElev = s.terrainY;
      if (s.terrainY > maxElev) maxElev = s.terrainY;
      if (s.designY > maxElev) maxElev = s.designY;
    }
    minElev = Math.floor((minElev - 15) / 25) * 25;
    maxElev = Math.ceil((maxElev + 35) / 50) * 50;
    const elevSpan = Math.max(60, maxElev - minElev);

    const padL = 46;
    const padR = 16;
    const padT = 16;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const xOfKm = km => padL + (km / totalKm) * plotW;
    const yOfElev = e => padT + (1 - (e - minElev) / elevSpan) * plotH;

    // Background drafting grid
    ctx.fillStyle = '#fbf8f1';
    ctx.fillRect(padL, padT, plotW, plotH);

    // Sea fill below 0m
    if (minElev < 0) {
      const yZero = yOfElev(0);
      const yBottom = yOfElev(minElev);
      ctx.fillStyle = 'rgba(130, 178, 201, 0.28)';
      ctx.fillRect(padL, yZero, plotW, yBottom - yZero);
    }

    // Horizontal elevation grid lines
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const elevStep = elevSpan > 600 ? 250 : elevSpan > 280 ? 100 : 50;
    for (let e = Math.ceil(minElev / elevStep) * elevStep; e <= maxElev; e += elevStep) {
      const y = yOfElev(e);
      ctx.strokeStyle = e === 0 ? 'rgba(65, 118, 140, 0.45)' : 'rgba(44, 58, 66, 0.11)';
      ctx.lineWidth = e === 0 ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#53626b';
      ctx.fillText(`${e}m`, padL - 6, y);
    }

    // Vertical stationing km grid
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const kmStep = totalKm > 30 ? 5 : totalKm > 12 ? 2 : 1;
    for (let km = 0; km <= totalKm; km += kmStep) {
      const x = xOfKm(km);
      ctx.strokeStyle = 'rgba(44, 58, 66, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = '#53626b';
      ctx.fillText(`K${km}`, x, padT + plotH + 6);
    }

    // Fill natural terrain profile silhouette
    ctx.beginPath();
    ctx.moveTo(xOfKm(0), padT + plotH);
    for (let i = 0; i < stakes.length; i++) {
      const s = stakes[i];
      ctx.lineTo(xOfKm(s.distM / 1000), yOfElev(s.terrainY));
    }
    ctx.lineTo(xOfKm(totalKm), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = 'rgba(181, 158, 126, 0.34)';
    ctx.fill();

    // Stroke natural ground surface line
    ctx.beginPath();
    for (let i = 0; i < stakes.length; i++) {
      const s = stakes[i];
      const x = xOfKm(s.distM / 1000);
      const y = yOfElev(s.terrainY);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#8b7355';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Draw bridge piers & tunnel overburden shading
    for (let i = 1; i < stakes.length; i++) {
      const s = stakes[i];
      const x = xOfKm(s.distM / 1000);
      const yRail = yOfElev(s.designY);
      const yGround = yOfElev(s.terrainY);

      if (s.struct === 'bridge' && i % 2 === 0) {
        ctx.strokeStyle = 'rgba(38, 56, 68, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, yRail);
        ctx.lineTo(x, Math.min(padT + plotH, yGround));
        ctx.stroke();
      }
    }

    // Draw designed railway grade profile segment-by-segment (Ground solid, Bridge bold cased, Tunnel dashed!)
    for (const seg of line.segments) {
      ctx.save();
      ctx.beginPath();
      for (let i = seg.startIndex; i <= seg.endIndex; i++) {
        const s = stakes[i];
        const x = xOfKm(s.distM / 1000);
        const y = yOfElev(s.designY);
        if (i === seg.startIndex) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      if (seg.type === 'tunnel') {
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = '#1f2b33';
        ctx.lineWidth = 2.2;
      } else if (seg.type === 'bridge') {
        ctx.strokeStyle = '#1d6fa5';
        ctx.lineWidth = 2.8;
      } else {
        ctx.strokeStyle = line.trackSpec.colorHex;
        ctx.lineWidth = 2.4;
      }
      ctx.stroke();
      ctx.restore();
    }

    // Passing sidings markers on chart
    for (const sid of line.passingSidings) {
      const x = xOfKm(sid.distKm);
      const y = yOfElev(sid.y);
      ctx.fillStyle = '#2b5b6c';
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Border box
    ctx.strokeStyle = 'rgba(43, 57, 66, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);
  }
}
