// Ported from script/Assets.js
export interface Sprites {
  mainMenuBackground: HTMLImageElement;
  background: HTMLImageElement;
  ball: HTMLImageElement;
  redBall: HTMLImageElement;
  yellowBall: HTMLImageElement;
  blackBall: HTMLImageElement;
  stick: HTMLImageElement;
  twoPlayersButton: HTMLImageElement;
  twoPlayersButtonHover: HTMLImageElement;
  onePlayersButton: HTMLImageElement;
  onePlayersButtonHover: HTMLImageElement;
  muteButton: HTMLImageElement;
  muteButtonHover: HTMLImageElement;
  muteButtonPressed: HTMLImageElement;
  muteButtonPressedHover: HTMLImageElement;
  easyButton: HTMLImageElement;
  easyButtonHover: HTMLImageElement;
  mediumButton: HTMLImageElement;
  mediumButtonHover: HTMLImageElement;
  hardButton: HTMLImageElement;
  hardButtonHover: HTMLImageElement;
  backButton: HTMLImageElement;
  backButtonHover: HTMLImageElement;
  continueButton: HTMLImageElement;
  continueButtonHover: HTMLImageElement;
  insaneButton: HTMLImageElement;
  insaneButtonHover: HTMLImageElement;
  controls: HTMLImageElement;
}

export interface Sounds {
  side: HTMLAudioElement;
  ballsCollide: HTMLAudioElement;
  strike: HTMLAudioElement;
  hole: HTMLAudioElement;
  jazzTune: HTMLAudioElement;
  fadeOut(sound: HTMLAudioElement, onStop?: () => void): void;
}

function loadSprite(src: string): Promise<HTMLImageElement> {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.src = src;
  });
}

function loadSound(src: string): HTMLAudioElement {
  const a = new Audio(src);
  a.load();
  return a;
}

export interface AssetOverrides {
  background?:  string;
  ball?:        string;
  redBall?:     string;
  yellowBall?:  string;
  blackBall?:   string;
  stick?:       string;
}

export async function loadAssets(base = '/pool/assets', overrides: AssetOverrides = {}): Promise<{ sprites: Sprites; sounds: Sounds }> {
  const sp = `${base}/sprites/`;
  const so = `${base}/sounds/`;

  const [
    mainMenuBackground, background, ball, redBall, yellowBall, blackBall, stick,
    twoPlayersButton, twoPlayersButtonHover, onePlayersButton, onePlayersButtonHover,
    muteButton, muteButtonHover, muteButtonPressed, muteButtonPressedHover,
    easyButton, easyButtonHover, mediumButton, mediumButtonHover,
    hardButton, hardButtonHover, backButton, backButtonHover,
    continueButton, continueButtonHover, insaneButton, insaneButtonHover, controls,
  ] = await Promise.all([
    loadSprite(sp + 'main_menu_background.png'),
    loadSprite(overrides.background  ?? sp + 'spr_background4.png'),
    loadSprite(overrides.ball        ?? sp + 'spr_ball2.png'),
    loadSprite(overrides.redBall     ?? sp + 'spr_redBall2.png'),
    loadSprite(overrides.yellowBall  ?? sp + 'spr_yellowBall2.png'),
    loadSprite(overrides.blackBall   ?? sp + 'spr_blackBall2.png'),
    loadSprite(overrides.stick       ?? sp + 'spr_stick.png'),
    loadSprite(sp + '2_players_button.png'),
    loadSprite(sp + '2_players_button_hover.png'),
    loadSprite(sp + '1_player_button.png'),
    loadSprite(sp + '1_player_button_hover.png'),
    loadSprite(sp + 'mute_button.png'),
    loadSprite(sp + 'mute_button_hover.png'),
    loadSprite(sp + 'mute_button_pressed.png'),
    loadSprite(sp + 'mute_button_pressed_hover.png'),
    loadSprite(sp + 'easy_button.png'),
    loadSprite(sp + 'easy_button_hover.png'),
    loadSprite(sp + 'medium_button.png'),
    loadSprite(sp + 'medium_button_hover.png'),
    loadSprite(sp + 'hard_button.png'),
    loadSprite(sp + 'hard_button_hover.png'),
    loadSprite(sp + 'back_button.png'),
    loadSprite(sp + 'back_button_hover.png'),
    loadSprite(sp + 'continue_button.png'),
    loadSprite(sp + 'continue_button_hover.png'),
    loadSprite(sp + 'insane_button.png'),
    loadSprite(sp + 'insane_button_hover.png'),
    loadSprite(sp + 'controls.png'),
  ]);

  const sprites: Sprites = {
    mainMenuBackground, background, ball, redBall, yellowBall, blackBall, stick,
    twoPlayersButton, twoPlayersButtonHover, onePlayersButton, onePlayersButtonHover,
    muteButton, muteButtonHover, muteButtonPressed, muteButtonPressedHover,
    easyButton, easyButtonHover, mediumButton, mediumButtonHover,
    hardButton, hardButtonHover, backButton, backButtonHover,
    continueButton, continueButtonHover, insaneButton, insaneButtonHover, controls,
  };

  const sounds: Sounds = {
    side:        loadSound(so + 'Side.wav'),
    ballsCollide:loadSound(so + 'BallsCollide.wav'),
    strike:      loadSound(so + 'Strike.wav'),
    hole:        loadSound(so + 'Hole.wav'),
    jazzTune:    loadSound(so + 'Bossa Antigua.mp3'),
    fadeOut(sound, onStop) {
      const id = setInterval(() => {
        if (sound.volume >= 0.05) sound.volume -= 0.05;
        else { sound.pause(); clearInterval(id); onStop?.(); }
      }, 400);
    },
  };

  return { sprites, sounds };
}
