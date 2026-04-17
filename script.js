// ==========================================
// Variables & State
// ==========================================
const videoElement = document.getElementById('input_video');
const canvasElement = document.getElementById('output_canvas');
const canvasCtx = canvasElement.getContext('2d');
const threeCanvas = document.getElementById('three_canvas');
const loadingText = document.getElementById('loading');

// Debug UI
const debugEl = document.createElement('div');
debugEl.style.cssText = 'position:absolute;top:10px;left:10px;color:lime;font-family:monospace;font-size:16px;z-index:9999;background:rgba(0,0,0,0.7);padding:15px;pointer-events:none;border-radius:5px;';
document.body.appendChild(debugEl);

// 3D Engine state
let scene, camera, renderer, earth;
let atmosphere, stars, auraParticles; // Added visual elements
let trailMeshes = [];
let trailIndex = 0;
const maxTrail = 40;
const LERP_FACTOR = 0.15;

// Logical state
let targetPosition = new THREE.Vector3(0, 0, 0);
let velocityRotation = { x: 0, y: 0 };
let currentRotation = { x: 0, y: 0 };
let targetScale = 1.0;
let currentScale = 1.0;
let isEarthVisible = true;
let currentEarthVisibility = 1.0;
let lastFistTime = 0;
let gestureState = 'NONE';
let controlMode = "NONE"; // NONE | ROTATE | ZOOM

let prevRightHandX = null;
let prevRightHandY = null;

// Exponential Moving Average (EMA) for Smoothing Jitter
class EMA {
    constructor(alpha) {
        this.alpha = alpha;
        this.val = null;
    }
    update(v) {
        if (this.val === null) {
            this.val = v;
            return v;
        }
        this.val = this.alpha * v + (1 - this.alpha) * this.val;
        return this.val;
    }
}
const leftEmaX = new EMA(0.15);
const leftEmaY = new EMA(0.15);
const rightEmaX = new EMA(0.2);
const rightEmaY = new EMA(0.2);
const pinchEma = new EMA(0.2);

// ==========================================
// Three.js Setup
// ==========================================
function initThree() {
    scene = new THREE.Scene();
    
    // Camera matches the screen
    camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.z = 10;

    renderer = new THREE.WebGLRenderer({ canvas: threeCanvas, alpha: true, antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(window.devicePixelRatio);

    // Lighting Upgrade
    const ambientLight = new THREE.AmbientLight(0x404040, 0.4); // Cooler ambient
    scene.add(ambientLight);
    
    const hemiLight = new THREE.HemisphereLight(0xebf2ff, 0x080820, 1.2); // Sky / Ground atmospheric lighting
    scene.add(hemiLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 2.5); // Stronger sun-like light
    directionalLight.position.set(5, 3, 5);
    scene.add(directionalLight);

    // Earth Mesh
    const geometry = new THREE.SphereGeometry(1.5, 64, 64);
    
    // Load NASA high-res texture (using a reliable CORS-friendly CDN)
    const textureLoader = new THREE.TextureLoader();
    const earthTexture = textureLoader.load('https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg');
    
    // Earth Material Upgrade
    const material = new THREE.MeshPhongMaterial({ 
        map: earthTexture,
        shininess: 30, // Increased shininess
        specular: new THREE.Color(0x333333), // Specular highlight
        emissive: new THREE.Color(0x112244), // Subtle emissive glow
        emissiveIntensity: 0.2
    });
    
    earth = new THREE.Mesh(geometry, material);
    scene.add(earth);

    // 1 & 2. Earth Glow (Atmosphere / Fresnel Aura Effect)
    const atmosphereGeo = new THREE.SphereGeometry(1.5 * 1.1, 64, 64);
    
    // Custom Shader for Edge Glow / Fresnel
    const vertexShader = `
        varying vec3 vNormal;
        void main() {
            vNormal = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `;
    const fragmentShader = `
        uniform float time;
        varying vec3 vNormal;
        void main() {
            float intensity = pow(0.6 - dot(vNormal, vec3(0, 0, 1.0)), 2.5);
            float pulse = 1.0 + 0.3 * sin(time * 3.0); // Breathing effect multiplier
            gl_FragColor = vec4(0.3, 0.6, 1.0, 1.0) * intensity * pulse;
        }
    `;

    const atmosphereMat = new THREE.ShaderMaterial({
        uniforms: { time: { value: 0.0 } },
        vertexShader,
        fragmentShader,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false
    });

    atmosphere = new THREE.Mesh(atmosphereGeo, atmosphereMat);
    // Add to earth so it transforms automatically with it
    earth.add(atmosphere);

    // --- Trail Effect Implementation ---
    const trailGeo = new THREE.SphereGeometry(0.12, 16, 16);
    const trailMat = new THREE.MeshBasicMaterial({
        color: 0x44ccff,
        transparent: true,
        opacity: 0.6,
        blending: THREE.AdditiveBlending,
        depthWrite: false
    });
    
    for(let i = 0; i < maxTrail; i++) {
        const mesh = new THREE.Mesh(trailGeo, trailMat);
        mesh.visible = false;
        scene.add(mesh); // Add to scene (not earth) so trails stay behind as earth moves
        trailMeshes.push({ mesh: mesh, life: 0 });
    }
    // -----------------------------------

    // 4. Starfield Background
    const starsGeometry = new THREE.BufferGeometry();
    const starsMaterial = new THREE.PointsMaterial({
        color: 0xffffff,
        size: 0.1,
        transparent: true,
        opacity: 0.8,
        sizeAttenuation: true
    });

    const starsVertices = [];
    for(let i = 0; i < 2000; i++) {
        const x = (Math.random() - 0.5) * 200;
        const y = (Math.random() - 0.5) * 200;
        const z = -20 - Math.random() * 100; // Place behind the earth
        starsVertices.push(x, y, z);
    }
    starsGeometry.setAttribute('position', new THREE.Float32BufferAttribute(starsVertices, 3));
    stars = new THREE.Points(starsGeometry, starsMaterial);
    scene.add(stars);

    // 7. Floating Aura Particles (Orbiting Earth)
    const auraGeo = new THREE.BufferGeometry();
    const auraMat = new THREE.PointsMaterial({
        color: 0x44aaff,
        size: 0.05,
        blending: THREE.AdditiveBlending,
        transparent: true,
        opacity: 0.6
    });

    const auraVertices = [];
    for(let i = 0; i < 150; i++) {
        // Spherical distribution around earth
        const r = 1.6 + Math.random() * 0.8;
        const theta = Math.random() * 2 * Math.PI;
        const phi = Math.acos((Math.random() * 2) - 1);
        
        const x = r * Math.sin(phi) * Math.cos(theta);
        const y = r * Math.sin(phi) * Math.sin(theta);
        const z = r * Math.cos(phi);
        auraVertices.push(x, y, z);
    }
    auraGeo.setAttribute('position', new THREE.Float32BufferAttribute(auraVertices, 3));
    auraParticles = new THREE.Points(auraGeo, auraMat);
    earth.add(auraParticles);

    window.addEventListener('resize', onWindowResize, false);
    
    animate();
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    canvasElement.width = window.innerWidth;
    canvasElement.height = window.innerHeight;
}

// Map normalized screen coordinates to 3D world space
function get3DPosFromScreen(normalizedX, normalizedY, depth = 10) {
    // MediaPipe gives mirrored X when we display mirrored, so we map accordingly
    // Because we display video mirrored (transform: scaleX(-1)), we must invert X
    const x = normalizedX * 2 - 1;
    const y = -(normalizedY * 2 - 1);

    const vector = new THREE.Vector3(x, y, 0.5);
    vector.unproject(camera);
    
    const dir = vector.sub(camera.position).normalize();
    const distance = depth; // Distance from camera
    return camera.position.clone().add(dir.multiplyScalar(distance));
}

// ==========================================
// MediaPipe Hands Setup
// ==========================================
const hands = new Hands({locateFile: (file) => {
    return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
}});

hands.setOptions({
    maxNumHands: 2,
    modelComplexity: 1,
    minDetectionConfidence: 0.7,
    minTrackingConfidence: 0.7
});

hands.onResults(onResults);

const cameraUtils = new Camera(videoElement, {
    onFrame: async () => {
        await hands.send({image: videoElement});
    },
    width: 1280,
    height: 720
});

cameraUtils.start().then(() => {
    loadingText.style.display = 'none';
    canvasElement.width = window.innerWidth;
    canvasElement.height = window.innerHeight;
});

// ==========================================
// Hand Tracking Logic
// ==========================================
function onResults(results) {
    // Draw raw video to canvas (mirrored)
    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
    canvasCtx.scale(-1, 1);
    canvasCtx.translate(-canvasElement.width, 0);
    canvasCtx.drawImage(results.image, 0, 0, canvasElement.width, canvasElement.height);
    canvasCtx.restore();

    let leftHandBody = null;
    let rightHandBody = null;

    if (results.multiHandLandmarks && results.multiHandedness) {
        // Note: Because video is mirrored, MediaPipe's "Right" is visually our "Left" and vice versa.
        // We look at handedness.label but invert logic for natural mirror feeling.
        for (let i = 0; i < results.multiHandedness.length; i++) {
            const classification = results.multiHandedness[i].label; // "Left" or "Right"
            const landmarks = results.multiHandLandmarks[i];

            if (classification === 'Right') {
                leftHandBody = landmarks; // Physically user's left hand shown on screen left
            } else {
                rightHandBody = landmarks;
            }
        }
    }

    // --- Left Hand (Controls Earth Position ONLY) ---
    if (leftHandBody) {
        // Use middle finger MCP (landmark 9) as the center point above hand
        const mcp = leftHandBody[9];
        const smoothedX = leftEmaX.update(mcp.x);
        const smoothedY = leftEmaY.update(mcp.y);

        const hoverOffset = 0.15; // Offset to place Earth *above* the hand
        const worldPos = get3DPosFromScreen(smoothedX, smoothedY - hoverOffset, 10);
        targetPosition.copy(worldPos);
    } else {
        // Reset left hand EMA filter when hand is lost to prevent snapping back
        leftEmaX.val = null;
        leftEmaY.val = null;
    }

    // --- Right Hand (Controls Interactions ONLY) ---
    if (rightHandBody) {
        const wrist = rightHandBody[0];
        const tips = [rightHandBody[8], rightHandBody[12], rightHandBody[16], rightHandBody[20]]; // Index, Middle, Ring, Pinky
        let openFingers = 0;
        
        tips.forEach((tip, index) => {
            const mcp = rightHandBody[index * 4 + 5]; // mcp joint
            const distTip = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
            const distMcp = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
            // Stricter checking threshold (1.2x length) before calling open
            if (distTip > distMcp * 1.2) openFingers++;
        });

        // 1. Gesture: Smooth Pinch Zoom (Thumb tip = 4, Index tip = 8)
        const thumbTip = rightHandBody[4];
        const indexTip = rightHandBody[8];
        const rawPinchDist = Math.hypot(thumbTip.x - indexTip.x, thumbTip.y - indexTip.y);
        const pinchDist = pinchEma.update(rawPinchDist);
        
        const isPinch = pinchDist < 0.04;
        const isOpen = openFingers >= 3;

        // MODE LOCK SYSTEM
        if (controlMode === "NONE") {
            if (isPinch) controlMode = "ZOOM";
            else if (isOpen) controlMode = "ROTATE";
        }

        // RESET condition
        if (!isPinch && !isOpen) {
            controlMode = "NONE";
        }

        if (controlMode === "ZOOM") {
            gestureState = "ZOOM";
            isEarthVisible = true;

            const mappedScale = Math.max(0.3, Math.min(5.0, pinchDist * 25));
            targetScale = mappedScale;

            prevRightHandX = null;
            prevRightHandY = null;

        } else if (controlMode === "ROTATE") {
            gestureState = "ROTATE";
            isEarthVisible = true;

            targetScale = currentScale; // keep scale stable

            const rightCenterX = rightEmaX.update(rightHandBody[9].x);
            const rightCenterY = rightEmaY.update(rightHandBody[9].y);

            if (prevRightHandX !== null) {
                const deltaX = rightCenterX - prevRightHandX;
                const deltaY = rightCenterY - prevRightHandY;

                velocityRotation.y += deltaX * 1.2;
                velocityRotation.x += deltaY * 1.2;
            }

            prevRightHandX = rightCenterX;
            prevRightHandY = rightCenterY;

        } else {
            gestureState = "IDLE";
            prevRightHandX = null;
            prevRightHandY = null;
        }
    } else {
        gestureState = 'NO ACTION';
        prevRightHandX = null;
        prevRightHandY = null;
        rightEmaX.val = null;
        rightEmaY.val = null;
        pinchEma.val = null;
        lastFistTime = 0;
    }

    // Render debug interface overlay
    debugEl.innerHTML = `
        <strong>Gesture:</strong> ${gestureState}<br>
        <strong>Visible:</strong> ${isEarthVisible}<br>
        <strong>Scale Target:</strong> ${targetScale.toFixed(2)}<br>
        <strong>Velocity Y:</strong> ${velocityRotation.y.toFixed(3)}
    `;
}

// ==========================================
// Animation Loop
// ==========================================
function animate() {
    requestAnimationFrame(animate);

    if (earth) {
        // Apply momentum-based velocity tracking
        currentRotation.y += velocityRotation.y;
        currentRotation.x += velocityRotation.x;
        
        // Add friction damping so it glides to a stop
        velocityRotation.y *= 0.90; 
        velocityRotation.x *= 0.90;

        earth.rotation.y += 0.002 + velocityRotation.y; // Base constant spin + hand spin
        earth.rotation.x = THREE.MathUtils.lerp(earth.rotation.x, currentRotation.x, LERP_FACTOR);

        // Update breathing atmosphere glow
        if (atmosphere) {
            atmosphere.material.uniforms.time.value = Date.now() * 0.001;
        }

        // 8. Smooth Visual Polish - Floating/pulsing Aura Particles
        if(auraParticles) {
            auraParticles.rotation.y -= 0.001; // Orbit backward slowly
            auraParticles.rotation.x += 0.0005;
            
            // Pulsing opacity effect
            const pulse = (Math.sin(Date.now() * 0.001) + 1) / 2; // 0.0 to 1.0
            auraParticles.material.opacity = 0.3 + (pulse * 0.5); // 0.3 to 0.8 pulse
        }

        // Slowly drift stars background
        if(stars) {
            stars.rotation.y += 0.0002;
        }

        // --- Magic Trail Effect Logic ---
        if (isEarthVisible && currentEarthVisibility > 0.5) {
            // Spawn new trail particles
            const t = trailMeshes[trailIndex];
            t.mesh.position.copy(earth.position);
            // Slight random scatter
            t.mesh.position.x += (Math.random() - 0.5) * 0.8;
            t.mesh.position.y += (Math.random() - 0.5) * 0.8;
            t.mesh.position.z += (Math.random() - 0.5) * 0.8;
            t.life = 1.0;
            t.mesh.visible = true;
            
            trailIndex = (trailIndex + 1) % maxTrail;
        }
        
        // Update and shrink existing trails
        for(let i = 0; i < maxTrail; i++) {
            const t = trailMeshes[i];
            if (t.life > 0) {
                t.life -= 0.03; // Decay rate
                t.mesh.scale.setScalar(Math.max(0, t.life * currentScale * 0.8)); // Sync with earth scale
                if (t.life <= 0) t.mesh.visible = false;
            }
        }
        // --------------------------------

        // Smooth Position
        earth.position.lerp(targetPosition, 0.15);

        // Float effect
        earth.position.y += Math.sin(Date.now() * 0.002) * 0.002;

        // Smooth Scale clamped mapping
        currentScale = THREE.MathUtils.lerp(currentScale, targetScale, 0.1); 
        earth.scale.set(currentScale, currentScale, currentScale);

        // Smooth Visibility transition
        const targetVis = isEarthVisible ? 1.0 : 0.001; 
        currentEarthVisibility = THREE.MathUtils.lerp(currentEarthVisibility, targetVis, 0.1);
        
        if (currentEarthVisibility < 0.01) {
            earth.visible = false;
        } else {
            earth.visible = true;
            // Base scale multiplied by visibility multiplier for smooth disappearing effect
            earth.scale.setScalar(currentScale * currentEarthVisibility); 
        }
    }

    renderer.render(scene, camera);
}

// Start
initThree();