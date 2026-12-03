module.exports = {
  packagerConfig: { asar: true },
  makers: [
    { name: '@electron-forge/maker-squirrel', platforms: ['win32'] },
    { name: '@electron-forge/maker-dmg', platforms: ['darwin'] },
    {
      name: '@electron-forge/maker-deb',
      platforms: ['linux'],
      config: { options: { bin: 'UnifyDock', maintainer: 'UnifyDock contributors', homepage: 'https://github.com/MtjKvc/unifydock' } },
    },
  ],
};
