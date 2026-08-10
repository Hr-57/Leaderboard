// Tiny self-contained canvas confetti burst. No dependencies, no CDN.
// Usage: window.fireConfetti() or window.fireConfetti({ particleCount: 160 })
(function () {
  var COLORS = ['#6d5ef8', '#ff5fa2', '#21d4b4', '#ffcf4d', '#59c2c8'];

  function fireConfetti(opts) {
    opts = opts || {};
    var particleCount = opts.particleCount || 140;
    var duration = opts.duration || 2600;

    var canvas = document.createElement('canvas');
    canvas.className = 'confetti-canvas';
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');

    var particles = [];
    for (var i = 0; i < particleCount; i++) {
      particles.push({
        x: canvas.width / 2 + (Math.random() - 0.5) * 200,
        y: canvas.height * 0.28 + (Math.random() - 0.5) * 40,
        vx: (Math.random() - 0.5) * 11,
        vy: Math.random() * -9 - 4,
        size: Math.random() * 7 + 4,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        rotation: Math.random() * 360,
        spin: (Math.random() - 0.5) * 14,
        shape: Math.random() > 0.5 ? 'rect' : 'circle',
        gravity: 0.22 + Math.random() * 0.12,
        drag: 0.985,
      });
    }

    var start = null;

    function frame(ts) {
      if (!start) start = ts;
      var elapsed = ts - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      var alive = false;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.spin;

        if (p.y < canvas.height + 20) alive = true;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = Math.max(0, 1 - elapsed / duration);
        if (p.shape === 'rect') {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (elapsed < duration && alive) {
        requestAnimationFrame(frame);
      } else {
        canvas.remove();
      }
    }

    requestAnimationFrame(frame);

    window.addEventListener(
      'resize',
      function onResize() {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
      },
      { once: true }
    );
  }

  window.fireConfetti = fireConfetti;
})();
